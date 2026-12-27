"""Render the chart for tests."""
import pathlib
import shutil
import subprocess
import tempfile

import yaml

CHART = pathlib.Path(__file__).resolve().parent.parent
SITE = 'development'
PROMETHEUS_IMAGE = 'prom/prometheus:v3.1.0'


def promtool_test(test_yaml, **run_args):
    """Run `promtool test rules` on a test file's content and return the finished process."""
    with tempfile.TemporaryDirectory() as tmp:
        pathlib.Path(tmp).chmod(0o755)  # promtool in the container runs as nobody
        test_file = pathlib.Path(tmp) / 'test.yaml'
        test_file.write_text(yaml.safe_dump(test_yaml, sort_keys=False))
        if shutil.which('promtool'):
            cmd = ['promtool', 'test', 'rules', str(test_file)]
        else:
            cmd = ['docker', 'run', '--rm', '--entrypoint', 'promtool', '-v', f'{tmp}:/tests:ro',
                   PROMETHEUS_IMAGE, 'test', 'rules', f'/tests/{test_file.name}']
        return subprocess.run(cmd, **run_args)


def template(values=None):
    """Run `helm template` as a site's release and return the finished process.

    The rendered dashboards and alerts need none of the subcharts, which are packaged .tgz files
    (some from a private registry) that a fresh checkout doesn't have, so render a copy without them.
    """
    with tempfile.TemporaryDirectory() as tmp:
        chart = pathlib.Path(tmp) / 'chart'
        shutil.copytree(CHART, chart, ignore=shutil.ignore_patterns('charts', '*.tgz', 'Chart.lock', 'tests'))
        chart_yaml = chart / 'Chart.yaml'
        meta = yaml.safe_load(chart_yaml.read_text())
        meta.pop('dependencies', None)
        chart_yaml.write_text(yaml.safe_dump(meta))
        values_file = pathlib.Path(tmp) / 'values.yaml'
        values_file.write_text(yaml.safe_dump(values or {}))
        return subprocess.run(
            ['helm', 'template', 'opala', str(chart), '-f', str(values_file),
             '--set', f'global.mclabels.environment={SITE}',
             '--set', 'opa.opaEnvironment=development'],
            capture_output=True, text=True)


def render(values=None):
    """Return the rendered Kubernetes objects."""
    result = template(values)
    if result.returncode != 0:
        raise RuntimeError(result.stderr)
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]
