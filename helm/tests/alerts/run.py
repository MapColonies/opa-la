#!/usr/bin/env python3
"""Test the alert rules rendered from the chart: their queries, structure and settings.

Usage: python3 helm/tests/alerts/run.py
Needs helm and PyYAML, plus promtool or docker (falls back to the prom/prometheus image).
"""
import pathlib
import sys
import unittest

import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from chart import promtool_test, render, template  # noqa: E402

ALERTS_LABEL = 'mapcolonies.io/grafana-alerts'


def alerts_on(rule=None, **values):
    alerts = {'enabled': True}
    if rule is not None:
        alerts['rules'] = {'opaUnavailable': rule}
    return {'alerts': alerts, **values}


def alert_config_maps(values=None):
    return [doc for doc in render(values)
            if doc['kind'] == 'ConfigMap' and doc['metadata'].get('labels', {}).get(ALERTS_LABEL) == 'true']


def rule_file(values):
    config_maps = alert_config_maps(values)
    assert len(config_maps) == 1, f'expected one alert ConfigMap, got {len(config_maps)}'
    (body,) = config_maps[0]['data'].values()
    return yaml.safe_load(body)


def rules(file):
    return {rule['uid']: rule for group in file.get('groups', []) for rule in group['rules']}


def deleted(file):
    return sorted(item['uid'] for item in file.get('deleteRules', []))


def query(rule):
    return next(q for q in rule['data'] if q['refId'] == 'A')


def condition(rule):
    model = next(q for q in rule['data'] if q['refId'] == rule['condition'])['model']
    (check,) = model['conditions']
    return check['evaluator']['type'], check['evaluator']['params'][0]


class Rendering(unittest.TestCase):
    def test_nothing_is_rendered_for_alerts_by_default(self):
        self.assertEqual([], alert_config_maps())

    def test_one_rule_per_enabled_environment_on_its_own_datasource(self):
        file = rule_file(alerts_on(dashboards={'environments': {
            'np': {'prometheusDatasourceUid': 'prom-np'},
            'stage': {'enabled': False},
            'prod': {'prometheusDatasourceUid': 'prom-prod'},
        }}))
        self.assertEqual(
            {'infra-OpaUnavailable-np': 'prom-np', 'infra-OpaUnavailable-prod': 'prom-prod'},
            {uid: query(rule)['datasourceUid'] for uid, rule in rules(file).items()})

    def test_rules_follow_the_alerting_conventions(self):
        file = rule_file(alerts_on())
        self.assertEqual(1, file['apiVersion'])
        self.assertLessEqual(set(file), {'apiVersion', 'groups', 'deleteRules'})
        (group,) = file['groups']
        self.assertEqual(('infra/opa-la', 'opa-la'), (group['folder'], group['name']))
        uids = [rule['uid'] for rule in group['rules']]
        self.assertEqual(len(uids), len(set(uids)))
        titles = [rule['title'] for rule in group['rules']]
        self.assertEqual(len(titles), len(set(titles)))
        for rule in group['rules']:
            self.assertLessEqual(len(rule['uid']), 40)
            self.assertEqual({'alert_team': 'infra', 'severity': 'critical', 'service': 'opa-la'}, rule['labels'])
            annotations = rule['annotations']
            self.assertEqual(('Infra', 'Belongs to Infra'), (annotations['team'], annotations['effect']))
            self.assertEqual(annotations['description'], annotations['event'])
            self.assertEqual(annotations['summary'], annotations['message'])
            self.assertEqual(('5m', 'Alerting', 'Error'), (rule['for'], rule['noDataState'], rule['execErrState']))

    def test_system_and_region_labels_come_from_global_alerting(self):
        cases = {
            'both': ({'system': 'mapcolonies', 'region': 'eastus'}, {'system': 'mapcolonies', 'region': 'eastus'}),
            'empty region': ({'system': 'mapcolonies', 'region': ''}, {'system': 'mapcolonies'}),
        }
        for name, (alerting, expected) in cases.items():
            with self.subTest(name):
                for rule in rules(rule_file(alerts_on(**{'global': {'alerting': alerting}}))).values():
                    self.assertEqual(expected, {k: v for k, v in rule['labels'].items() if k in ('system', 'region')})

    def test_messages_name_the_site_and_environment_with_first_steps(self):
        annotations = rules(rule_file(alerts_on()))['infra-OpaUnavailable-prod']['annotations']
        for text in (annotations['summary'], annotations['description']):
            self.assertIn('development', text)
            self.assertIn('production', text)
        self.assertIn('kubectl', annotations['description'])
        self.assertIn('scrape', annotations['description'])

    def test_each_rule_links_to_an_existing_panel(self):
        secret = next(doc for doc in render(alerts_on())
                      if doc['metadata']['name'].endswith('-dashboards-secret'))
        dashboards = [yaml.safe_load(body) for body in secret['stringData'].values()]
        panels = {(d['uid'], str(p['id'])) for d in dashboards for p in d['panels']}
        for rule in rules(rule_file(alerts_on())).values():
            annotations = rule['annotations']
            self.assertIn((annotations['__dashboardUid__'], annotations['__panelId__']), panels)

    def test_no_panel_link_without_dashboards(self):
        for rule in rules(rule_file(alerts_on(dashboards={'enabled': False}))).values():
            self.assertNotIn('__dashboardUid__', rule['annotations'])
            self.assertNotIn('__panelId__', rule['annotations'])


class Settings(unittest.TestCase):
    def test_duration_and_severity_apply_to_all_environments_or_one(self):
        file = rule_file(alerts_on({
            'for': '10m', 'severity': 'warning',
            'environments': {'prod': {'for': '2m', 'severity': 'critical'}},
        }))
        self.assertEqual(
            {'infra-OpaUnavailable-np': ('10m', 'warning'),
             'infra-OpaUnavailable-stage': ('10m', 'warning'),
             'infra-OpaUnavailable-prod': ('2m', 'critical')},
            {uid: (rule['for'], rule['labels']['severity']) for uid, rule in rules(file).items()})

    def test_alert_turned_off_for_one_environment_is_deleted_there(self):
        file = rule_file(alerts_on({'environments': {'np': {'enabled': False}}}))
        self.assertEqual(['infra-OpaUnavailable-prod', 'infra-OpaUnavailable-stage'], sorted(rules(file)))
        self.assertEqual(['infra-OpaUnavailable-np'], deleted(file))

    def test_alert_turned_off_everywhere_but_one_environment(self):
        file = rule_file(alerts_on({'enabled': False, 'environments': {'prod': {'enabled': True}}}))
        self.assertEqual(['infra-OpaUnavailable-prod'], sorted(rules(file)))
        self.assertEqual(['infra-OpaUnavailable-np', 'infra-OpaUnavailable-stage'], deleted(file))

    def test_alert_turned_off_lists_every_rule_for_deletion(self):
        file = rule_file(alerts_on({'enabled': False}))
        self.assertEqual({}, rules(file))
        self.assertEqual([], file.get('groups', []))
        self.assertEqual(
            ['infra-OpaUnavailable-np', 'infra-OpaUnavailable-prod', 'infra-OpaUnavailable-stage'], deleted(file))

    def test_rules_of_disabled_environments_are_deleted(self):
        file = rule_file(alerts_on(dashboards={'environments': {'stage': {'enabled': False}}}))
        self.assertEqual(['infra-OpaUnavailable-stage'], deleted(file))

    def test_no_enabled_environment_fails_naming_both_ways_out(self):
        disabled = {'enabled': False}
        result = template(alerts_on(dashboards={
            'enabled': False, 'environments': {'np': disabled, 'stage': disabled, 'prod': disabled}}))
        self.assertNotEqual(0, result.returncode)
        self.assertIn('alerts.enabled=false', result.stderr)

    def test_invalid_settings_fail_the_render_naming_the_setting(self):
        cases = {
            'alerts.enabled': {'alerts': {'enabled': 'yes'}},
            'alerts.rules': alerts_on() | {'alerts': {'enabled': True, 'rules': {'opaUnavailble': {}}}},
            'alerts.rules.opaUnavailable.for': alerts_on({'for': '5 minutes'}),
            'alerts.rules.opaUnavailable.severity': alerts_on({'severity': 'high'}),
            'alerts.rules.opaUnavailable.environments': alerts_on({'environments': {'production': {}}}),
            'alerts.rules.opaUnavailable.environments.prod.for': alerts_on({'environments': {'prod': {'for': ''}}}),
        }
        for setting, values in cases.items():
            with self.subTest(setting=setting):
                result = template(values)
                self.assertNotEqual(0, result.returncode)
                # the path separator depends on the Helm version
                self.assertIn(setting, result.stderr.replace('/', '.'))


def opa_pod(name, ready, site='development', environment='production', scraped='1x30'):
    """Series of one OPA pod: kube-state-metrics readiness and OPA's own metric."""
    series = []
    if ready is not None:
        series.append({'series': f'kube_pod_status_ready{{pod="{name}", condition="true"}}', 'values': ready})
    if scraped is not None:
        series.append({'series': f'last_success_bundle_activation{{instance="{name}", '
                                 f'mapcolonies_io_environment="{site}", '
                                 f'mapcolonies_io_opa_environment="{environment}"}}', 'values': scraped})
    return series


# name: (series, evaluation minute, whether the prod rule fires)
QUERY_CASES = {
    'one ready pod': (opa_pod('a', '1x30'), 20, False),
    'one of two pods down': (opa_pod('a', '1x30') + opa_pod('b', '0x30'), 20, False),
    'no pod ready, both still scraped': (opa_pod('a', '0x30') + opa_pod('b', '0x30'), 20, True),
    'pods disappeared': (opa_pod('a', '1x9 stale', scraped='1x9 stale'), 20, True),
    'no pods at all': ([], 20, True),
    'ready pod that briefly is not scraped': (opa_pod('a', '1x30', scraped='1x9 stale'), 20, False),
    'other sites and environments are ready': (
        opa_pod('a', '0x30') + opa_pod('other-site', '1x30', site='production')
        + opa_pod('other-env', '1x30', environment='staging'), 20, True),
    'kube-state-metrics scraped by two jobs': (
        opa_pod('a', '1x30') + [{'series': 'kube_pod_status_ready{pod="a", condition="true", job="second"}',
                                 'values': '1x30'}], 20, False),
}


class Queries(unittest.TestCase):
    def test_opa_unavailable_fires_only_when_no_pod_is_ready(self):
        rule = rules(rule_file(alerts_on()))['infra-OpaUnavailable-prod']
        self.assertEqual(('lt', 1), condition(rule))
        expr = query(rule)['model']['expr']
        tests = [{
            'name': name,
            'interval': '1m',
            'input_series': series,
            'promql_expr_test': [{
                'expr': f'count(({expr}) < 1)',
                'eval_time': f'{minute}m',
                'exp_samples': [{'value': 1}] if fires else [],
            }],
        } for name, (series, minute, fires) in QUERY_CASES.items()]
        result = promtool_test({'rule_files': [], 'tests': tests}, capture_output=True, text=True)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
