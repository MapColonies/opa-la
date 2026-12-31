{{/*
The alert rule file. Every known rule is either rendered or listed for deletion, because Grafana
keeps a rule that just leaves the file.
*/}}
{{- define "opa-la.alerts.file" -}}
{{- $enabledEnvs := dict -}}
{{- range include "opa-la.dashboards.environments" . | fromJsonArray -}}
{{- $_ := set $enabledEnvs .key . -}}
{{- end -}}
{{- $rules := list -}}
{{- $deletions := list -}}
{{- range $name := list "OpaUnavailable" -}}
{{- $key := untitle $name -}}
{{- $settings := get $.Values.alerts.rules $key -}}
{{- range $envKey := list "np" "stage" "prod" -}}
{{- $uid := printf "infra-%s-%s" $name $envKey -}}
{{- $override := get ($settings.environments | default dict) $envKey | default dict -}}
{{- $effective := deepCopy (omit $settings "environments") -}}
{{- range $setting, $value := $override -}}
{{- $_ := set $effective $setting $value -}}
{{- end -}}
{{- if and $effective.enabled (hasKey $enabledEnvs $envKey) -}}
{{- $args := dict "root" $ "env" (get $enabledEnvs $envKey) "uid" $uid "settings" $effective -}}
{{- $rules = append $rules (include (printf "opa-la.alerts.%s" $key) $args | fromYaml) -}}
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

{{- define "opa-la.alerts.rule" -}}
{{- /* team, effect, event, message, service, system and region are for the external alerting system */ -}}
{{- $annotations := dict
  "summary" .summary
  "description" .description
  "team" "Infra"
  "effect" "Belongs to Infra"
  "event" .description
  "message" .summary
-}}
{{- $labels := dict "alert_team" "infra" "severity" .settings.severity "service" "opa-la" -}}
{{- $alerting := dig "alerting" (dict) ((.root.Values.global | default dict) | toJson | fromJson) -}}
{{- range $label := list "system" "region" -}}
{{- with get $alerting $label -}}
{{- $_ := set $labels $label . -}}
{{- end -}}
{{- end -}}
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
  "labels" $labels
  "annotations" $annotations
) -}}
{{- end -}}

{{/*
Readiness comes from kube-state-metrics, site and environment from OPA's metrics, looked up over
1h so that missed scrapes don't count a ready pod out.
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
