{{- define "labels" -}}
app.kubernetes.io/part-of: sarkanyfogado
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
{{ include "selector" . }}
{{- end }}

{{- define "selector" -}}
app.kubernetes.io/name: {{ .root.Release.Name }}-{{ .name }}
{{- end }}

{{/* The strictest settings Kubernetes knows ("restricted" pod security). */}}
{{- define "podSecurity" -}}
runAsNonRoot: true
seccompProfile: { type: RuntimeDefault }
{{- end }}

{{- define "containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: [ALL] }
{{- end }}

{{/* Spread the replicas over nodes, so one failing node does not stop a service. */}}
{{- define "spread" -}}
- maxSkew: 1
  topologyKey: kubernetes.io/hostname
  whenUnsatisfiable: ScheduleAnyway
  labelSelector: { matchLabels: { {{ include "selector" . }} } }
{{- end }}

{{- define "secretName" -}}
{{ .Release.Name }}-secrets
{{- end }}

{{- /* A stopping pod keeps serving until the ingress and the other pods have
       noticed that it is leaving; without this a rollout loses requests. */}}
{{- define "drain" -}}
preStop: { sleep: { seconds: 5 } }
{{- end }}
