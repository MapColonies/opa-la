#!/usr/bin/env python3
"""Pass the rendered alert rule file through Grafana's provisioning guard and load it in a real Grafana.

Usage: python3 helm/tests/alerts/grafana.py
Needs helm, docker and PyYAML, and network access to fetch the guard from helm-charts-new.

Grafana queries a real Prometheus, which scrapes a fake target holding a ready OPA pod for np and
none for prod. stage gets a datasource that can't be reached. This checks what promtool can't:
Grafana's own threshold, no-data and error handling.
"""
import base64
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

import yaml

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from chart import PROMETHEUS_IMAGE, SITE, render  # noqa: E402

GRAFANA_IMAGE = 'grafana/grafana:13.2.5'  # the deployed version
TARGET_IMAGE = 'python:3.12-alpine'
# The guard of the deployed grafana chart
GUARD_URL = ('https://raw.githubusercontent.com/MapColonies/helm-charts-new/'
             '2ea94655edeeb9e44ad0fd8e3aabc2e953963a7e/charts/grafana/files/alerting-provisioning-guard.py')
RULE_FILE = 'namespace_test.configmap_opala-alerts-configmap.alerts.yaml'
TIMEOUT_SECONDS = 180

METRICS = f'''kube_pod_status_ready{{pod="opa-np",condition="true"}} 1
last_success_bundle_activation{{instance="opa-np",mapcolonies_io_environment="{SITE}",mapcolonies_io_opa_environment="development"}} 1
'''


def rendered_rule_file(rule):
    values = {
        'alerts': {'enabled': True, 'rules': {'opaUnavailable': rule}},
        'dashboards': {'environments': {'stage': {'prometheusDatasourceUid': 'unreachable'}}},
    }
    (config_map,) = [doc for doc in render(values) if doc['metadata']['name'] == 'opala-alerts-configmap']
    (body,) = config_map['data'].values()
    return body


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.parent.chmod(0o755)  # the containers run as other users
    path.write_text(content)
    path.chmod(0o644)


def guard(work, folder):
    """Run the provisioning guard as the alerts sidecar does, and fail if it removes the file."""
    script = work / 'guard' / 'guard.py'
    with urllib.request.urlopen(GUARD_URL, timeout=30) as response:
        write(script, response.read().decode())
    write(work / 'trusted-files', '')
    log = work / 'guard.log'
    subprocess.run([sys.executable, str(script)], check=True, env={
        **os.environ, 'FOLDER': str(folder), 'UNIQUE_FILENAMES': 'true',
        'GUARD_TRUSTED_FILES': str(work / 'trusted-files'), 'GUARD_LOG': str(log),
    })
    if not (folder / RULE_FILE).exists():
        raise AssertionError(f'the provisioning guard removed the rule file:\n{log.read_text()}')


def docker(*args):
    return subprocess.run(['docker', *args], check=True, capture_output=True, text=True).stdout.strip()


class Grafana:
    def __init__(self, url):
        self.url = url

    def request(self, path, method='GET'):
        auth = base64.b64encode(b'admin:admin').decode()
        request = urllib.request.Request(self.url + path, method=method, headers={'Authorization': f'Basic {auth}'})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)

    def provisioned_uids(self):
        return sorted(rule['uid'] for rule in self.request('/api/v1/provisioning/alert-rules'))

    def states(self):
        """Each rule's state, health and the states of its alert instances."""
        groups = self.request('/api/prometheus/grafana/api/v1/rules')['data']['groups']
        return {rule['name']: (rule['state'], rule['health'], sorted(a['state'] for a in rule.get('alerts', [])))
                for group in groups for rule in group['rules']}


def wait_for(description, check):
    deadline = time.monotonic() + TIMEOUT_SECONDS
    last = None
    while time.monotonic() < deadline:
        try:
            done, last = check()
            if done:
                return
        except OSError as error:  # not up yet
            last = error
        time.sleep(2)
    raise AssertionError(f'timed out waiting for {description}; last seen: {last}')


def run(work, name, containers):
    provisioning = work / 'provisioning'
    folder = provisioning / 'alerting'
    write(folder / RULE_FILE, rendered_rule_file({'for': '0s'}))
    guard(work, folder)

    write(provisioning / 'datasources' / 'datasources.yaml', yaml.safe_dump({'apiVersion': 1, 'datasources': [
        {'name': 'Prometheus', 'uid': 'prometheus', 'type': 'prometheus', 'url': f'http://{name}-prometheus:9090'},
        {'name': 'Unreachable', 'uid': 'unreachable', 'type': 'prometheus', 'url': 'http://127.0.0.1:1'},
    ]}))
    write(work / 'target' / 'metrics', METRICS)
    write(work / 'prometheus' / 'prometheus.yml', yaml.safe_dump({
        'global': {'scrape_interval': '1s'},
        'scrape_configs': [{'job_name': 'fake', 'honor_labels': True,
                            # http.server doesn't say the file is Prometheus text
                            'fallback_scrape_protocol': 'PrometheusText0.0.4',
                            'static_configs': [{'targets': [f'{name}-target:8000']}]}],
    }))
    provisioning.chmod(0o755)
    work.chmod(0o755)

    def start(role, *args):
        container = f'{name}-{role}'
        containers.append(container)
        docker('run', '-d', '--name', container, '--network', name, *args)
        return container

    start('target', '-v', f'{work / "target"}:/srv:ro', TARGET_IMAGE,
          'python', '-m', 'http.server', '8000', '--directory', '/srv')
    prometheus = start('prometheus', '-v', f'{work / "prometheus"}:/etc/prometheus:ro', PROMETHEUS_IMAGE)

    def scraped():
        result = subprocess.run(
            ['docker', 'exec', prometheus, 'promtool', 'query', 'instant', 'http://localhost:9090',
             'kube_pod_status_ready'], capture_output=True, text=True)
        return 'opa-np' in result.stdout, result.stdout + result.stderr

    wait_for('Prometheus to scrape the fake target', scraped)
    grafana_container = start(
        'grafana', '-p', '127.0.0.1::3000', '-v', f'{provisioning}:/etc/grafana/provisioning:ro',
        '-e', 'GF_ANALYTICS_REPORTING_ENABLED=false', '-e', 'GF_ANALYTICS_CHECK_FOR_UPDATES=false',
        '-e', 'GF_PLUGINS_PREINSTALL_DISABLED=true', GRAFANA_IMAGE)
    grafana = Grafana('http://' + docker('port', grafana_container, '3000/tcp').splitlines()[0])

    uids = ['infra-OpaUnavailable-np', 'infra-OpaUnavailable-prod', 'infra-OpaUnavailable-stage']

    def loaded():
        found = grafana.provisioned_uids()
        return found == uids, found

    wait_for(f'Grafana to load {uids}', loaded)

    expected = {
        'OpaUnavailable (development)': ('inactive', 'ok', ['Normal']),
        'OpaUnavailable (production)': ('firing', 'ok', ['Alerting']),
        # the Error state: an unhealthy rule with an alert, not one that reads as fine
        'OpaUnavailable (staging)': ('inactive', 'error', ['Error']),
    }

    def evaluated():
        states = grafana.states()
        return states == expected, states

    wait_for(f'rule states {expected}', evaluated)

    # Turning the alert off deletes its rules, and deleting them again is harmless
    write(folder / RULE_FILE, rendered_rule_file({'enabled': False}))
    guard(work, folder)
    for _ in range(2):
        grafana.request('/api/admin/provisioning/alerting/reload', method='POST')
        remaining = grafana.provisioned_uids()
        if remaining:
            raise AssertionError(f'rules not deleted: {remaining}')


def main():
    name = f'opala-alerts-test-{uuid.uuid4().hex[:8]}'
    containers = []
    with tempfile.TemporaryDirectory() as tmp:
        docker('network', 'create', name)
        try:
            run(pathlib.Path(tmp), name, containers)
        except BaseException:
            for container in containers:
                if container.endswith('-grafana'):
                    subprocess.run(['docker', 'logs', '--tail', '30', container])
            raise
        finally:
            for container in containers:
                subprocess.run(['docker', 'rm', '-f', '-v', container], capture_output=True)
            subprocess.run(['docker', 'network', 'rm', name], capture_output=True)
    print('PASS')


if __name__ == '__main__':
    main()
