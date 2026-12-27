{{/*
Helpers for the Grafana alert rules.
*/}}

{{/*
The rule file Grafana provisions: a rule for each alert and enabled environment, and a deletion for
every other rule the chart knows, because Grafana keeps a rule that just leaves the file.
Environments and their datasources are the dashboard ones.
*/}}
{{- define "opa-la.alerts.file" -}}
{{- $enabledEnvs := dict -}}
{{- range include "opa-la.dashboards.environments" . | fromJsonArray -}}
{{- $_ := set $enabledEnvs .key . -}}
{{- end -}}
{{- $rules := list -}}
{{- $deletions := list -}}
{{- range $alert := list (dict "name" "OpaUnavailable" "key" "opaUnavailable" "template" "opa-la.alerts.opaUnavailable") -}}
{{- $settings := get $.Values.alerts.rules $alert.key -}}
{{- range $envKey := list "np" "stage" "prod" -}}
{{- $uid := printf "infra-%s-%s" $alert.name $envKey -}}
{{- $override := get ($settings.environments | default dict) $envKey | default dict -}}
{{- $effective := merge (deepCopy $override) (omit $settings "environments") -}}
{{- /* merge ignores false overrides, so enabled is picked separately */ -}}
{{- $enabled := ternary $override.enabled $settings.enabled (hasKey $override "enabled") -}}
{{- if and $enabled (hasKey $enabledEnvs $envKey) -}}
{{- $args := dict "root" $ "env" (get $enabledEnvs $envKey) "uid" $uid "settings" $effective -}}
{{- $rules = append $rules (include $alert.template $args | fromYaml) -}}
{{- else -}}
{{- $deletions = append $deletions (dict "orgId" 1 "uid" $uid) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- $file := dict "apiVersion" 1 -}}
{{- if $rules -}}
{{- $_ := set $file "groups" (list (dict "orgId" 1 "name" "opa-la" "folder" "infra/opa-la" "interval" "1m" "rules" $rules)) -}}
{{- end -}}
{{- if $deletions -}}
{{- $_ := set $file "deleteRules" $deletions -}}
{{- end -}}
{{- toYaml $file -}}
{{- end -}}

{{/*
A rule of one environment, firing when its query's value passes the threshold.
Usage: include "opa-la.alerts.rule" (dict "root" . "env" $env "uid" "..." "settings" $settings
  "title" "..." "expr" "..." "operator" "lt" "threshold" 1 "noDataState" "OK"
  "summary" "..." "description" "..." "panel" (dict "dashboard" "uid" "id" 1))
*/}}
{{- define "opa-la.alerts.rule" -}}
{{- $annotations := dict "summary" .summary "description" .description -}}
{{- if .root.Values.dashboards.enabled -}}
{{- $_ := set $annotations "__dashboardUid__" .panel.dashboard -}}
{{- $_ := set $annotations "__panelId__" (toString .panel.id) -}}
{{- end -}}
{{- $query := dict
  "refId" "A"
  "datasourceUid" (trimSuffix "/" .env.prometheusDatasourceUid)
  "relativeTimeRange" (dict "from" 600 "to" 0)
  "model" (dict "refId" "A" "editorMode" "code" "instant" true "expr" .expr)
-}}
{{- $threshold := dict
  "refId" "C"
  "datasourceUid" "__expr__"
  "model" (dict "refId" "C" "type" "threshold" "expression" "A"
    "conditions" (list (dict "evaluator" (dict "type" .operator "params" (list .threshold)))))
-}}
{{- toYaml (dict
  "uid" .uid
  "title" (printf "%s (%s)" .title .env.name)
  "condition" "C"
  "data" (list $query $threshold)
  "for" .settings.for
  "noDataState" .noDataState
  "execErrState" "Error"
  "labels" (dict "alert_team" "infra" "severity" .settings.severity)
  "annotations" $annotations
) -}}
{{- end -}}

{{/*
No ready OPA. kube-state-metrics knows which pods are ready but not their site and environment,
which come from OPA's own metrics. Those are taken over the last hour, so that a ready pod that
missed some scrapes still counts.
*/}}
{{- define "opa-la.alerts.opaUnavailable" -}}
{{- $site := include "opa-la.environment" .root -}}
{{- $selector := printf "mapcolonies_io_environment=%q, mapcolonies_io_opa_environment=%q" $site .env.name -}}
{{- $expr := printf "count(max by (pod) (kube_pod_status_ready{condition=\"true\"}) == 1 and on(pod) label_replace(max by (instance) (last_over_time(last_success_bundle_activation{%s}[1h])), \"pod\", \"$1\", \"instance\", \"(.*)\")) or vector(0)" $selector -}}
{{- $description := printf `No OPA pod of site %[1]s, environment %[2]s is ready, so requests to it can't be authorized.
First steps:
1. Find the pods: kubectl get pods -A -l mapcolonies.io/environment=%[1]s,mapcolonies.io/opa-environment=%[2]s
2. If there are none, check the OPA release and its deployment's events.
3. If they aren't ready, check kubectl describe pod and kubectl logs. Readiness needs the bundle, so check the object storage and its secret.
4. If they are ready, check that Prometheus can scrape them and kube-state-metrics: a pod missing from either doesn't count.` $site .env.name -}}
{{- include "opa-la.alerts.rule" (merge (dict
  "title" "OpaUnavailable"
  "expr" $expr
  "operator" "lt"
  "threshold" 1
  "noDataState" "Alerting"
  "summary" (printf "No OPA is ready in site %s, environment %s." $site .env.name)
  "description" $description
  "panel" (dict "dashboard" "opala-overview" "id" 11)
) .) -}}
{{- end -}}
