// One JSON object per line, so `kubectl logs` output can be filtered with jq.
const service = process.env.SERVICE_NAME ?? 'local';

export function log(message: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), service, message, ...fields }));
}
