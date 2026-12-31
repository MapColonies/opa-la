#!/usr/bin/env python3
"""Run cases.yaml against the dashboard queries rendered from the chart.

Usage: python3 helm/tests/dashboards/run.py
Needs helm and PyYAML, plus promtool or docker (falls back to the prom/prometheus image).
"""
import json
import pathlib
import re
import sys

import yaml

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from chart import promtool_test, render  # noqa: E402

HERE = pathlib.Path(__file__).resolve().parent
EVAL_TIME = '20m'


def render_dashboards():
    secret = next(doc for doc in render()
                  if doc['kind'] == 'Secret' and doc['metadata']['name'].endswith('-dashboards-secret'))
    return {name.removesuffix('.json'): json.loads(body) for name, body in secret['stringData'].items()}


def find_query(dashboards, ref):
    dashboard, panel_id, ref_id = ref.split('/')

    def panels(ps):
        for p in ps:
            yield p
            yield from panels(p.get('panels', []))

    for p in panels(dashboards[dashboard]['panels']):
        if str(p['id']) == panel_id:
            for t in p.get('targets', []):
                if t.get('refId') == ref_id:
                    return t['expr']
    raise KeyError(f'no query {ref}')


def substitute(expr, variables):
    def var(m):
        name = m.group(1) or m.group(2)
        if name not in variables:
            raise KeyError(f'no value for Grafana variable {name} in: {expr}')
        return variables[name]

    return re.sub(r'\$\{([a-z_]+(?::[a-z]+)?)\}|\$([a-z_]+)', var, expr)


def main():
    cases = yaml.safe_load((HERE / 'cases.yaml').read_text())
    dashboards = render_dashboards()
    tests = []
    for group in cases['groups']:
        exprs = [{
            'expr': substitute(find_query(dashboards, t['query']), group['vars']),
            'eval_time': EVAL_TIME,
            'exp_samples': t['exp_samples'],
        } for t in group['tests']]
        tests.append({
            'name': group['name'],
            'interval': cases['evaluation_interval'],
            'input_series': cases['input_series'],
            'promql_expr_test': exprs,
        })
    return promtool_test({'rule_files': [], 'tests': tests}).returncode


if __name__ == '__main__':
    sys.exit(main())
