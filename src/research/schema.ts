import { z } from 'zod';
export const itemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
export const timestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const absoluteRemotePath = z.string().max(4096).startsWith('/').refine((v) => !/[\0\r\n]/.test(v));
const jobDirectory = z.union([absoluteRemotePath, z.literal('~')]);
const optionalText = z.string().max(200).refine((v) => !/[\0\r\n]/.test(v)).default('');
const portNumber = z.number().int().min(1).max(65535);
const portField = z.union([z.literal(''), z.string().regex(/^\d{1,5}$/).transform(Number).pipe(portNumber)]);
const workspaceFields = {
  name: z.string().trim().min(1).max(120).refine((v) => !/[\0\r\n]/.test(v)), cwd: absoluteRemotePath,
  gpu: optionalText, sessionName: optionalText, taskId: z.union([itemIdSchema, z.literal('')]).default(''),
  logPath: z.union([absoluteRemotePath, z.literal('')]).default(''),
};
export const workspaceFormSchema = z.object({ ...workspaceFields, remotePort: portField, localPort: portField });
export type WorkspaceFormInput = z.input<typeof workspaceFormSchema>;
export type WorkspaceFormOutput = z.output<typeof workspaceFormSchema>;
const optionalPort = z.union([portNumber, portField]).optional();
export const workspaceSchema = z.object({
  id: itemIdSchema.optional(), serverId: itemIdSchema, ...workspaceFields,
  remotePort: optionalPort, localPort: optionalPort,
});
export const runStatusSchema = z.enum(['prepared', 'starting', 'running', 'unknown', 'succeeded', 'failed', 'stopped']);
export const runInputSchema = z.object({
  id: itemIdSchema.optional(), serverId: itemIdSchema, workspaceId: itemIdSchema.nullish(), taskId: itemIdSchema.nullish(),
  name: z.string().trim().min(1).max(160), command: z.string().max(65536).default(''),
  cwd: jobDirectory.default('~'),
  gpu: z.string().max(2048).default(''),
  parameters: z.record(z.string().max(120), z.union([z.string().max(4096), z.number().finite(), z.boolean(), z.null()])).default({}),
  totalSteps: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish(), status: runStatusSchema.default('prepared'), startedAt: timestampSchema.nullish(),
});
export const metricPointSchema = z.object({ runId: itemIdSchema, name: z.string().regex(/^[A-Za-z][A-Za-z0-9_./-]{0,79}$/), value: z.number().finite().nullable(), at: timestampSchema, step: z.number().finite().nonnegative().nullable(), source: z.string().min(1).max(200), sourceId: z.string().min(1).max(300) });
export const runFormSchema = z.object({ name: runInputSchema.shape.name, command: z.string().trim().min(1).max(65536), cwd: absoluteRemotePath, gpu: z.string().max(2048).regex(/^[a-zA-Z0-9,._/-]*$/), totalSteps: z.string().max(16).regex(/^(?:[1-9]\d*)?$/), parameters: z.string().max(65536).refine((v) => { try { return runInputSchema.shape.parameters.safeParse(JSON.parse(v)).success; } catch { return false; } }) });
export type RunDraft = z.infer<typeof runFormSchema>;
export type RunInput = z.infer<typeof runInputSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;
export type MetricPoint = z.infer<typeof metricPointSchema>;
export type Run = RunInput & { id: string; status: RunStatus; createdAt: number; updatedAt: number; finishedAt: number | null; exitCode: number | null; lastError?: string | null; summary?: Array<{ name: string; value: number | null; at: number; step: number | null }>; events?: Array<{ id: string; kind: string; evidence: string; at: number }>; manifests?: Array<{ id: string; at: number }> };
export type MetricSeries = { points: Array<{ at: number; step?: number | null; value: number | null; min?: number | null; max?: number | null; missing?: number }>; total: number; downsampled: boolean };

export const collectorSchema = z.object({
  gatewayId: itemIdSchema,
  remoteId: itemIdSchema,
  port: z.number().int().min(1).max(65535),
  token: z.string().regex(/^[!-~]{32,512}$/),
});
export type CollectorConfig = z.infer<typeof collectorSchema>;

const jobCommand = z.string().max(65536).trim().min(1).refine((value) => !value.includes('\0'));
export const taskFormSchema = z.object({
  name: runInputSchema.shape.name,
  cwd: jobDirectory,
  gpu: runFormSchema.shape.gpu,
  command: jobCommand,
});
export type TaskDraft = z.infer<typeof taskFormSchema>;
export const slurmFormSchema = z.object({
  name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  partition: z.string().trim().regex(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/),
  time: z.string().regex(/^(?:\d{2,3}):[0-5]\d:[0-5]\d$/).refine((v) => /[1-9]/.test(v)),
  gpus: z.string().regex(/^(?:0|[1-9]\d{0,2})$/),
  cwd: jobDirectory,
  command: jobCommand.refine((value) => !value.includes('\r') && new TextEncoder().encode(value).length <= 65536),
});
export type SlurmDraft = z.infer<typeof slurmFormSchema>;

const ruleName = z.string().trim().max(120).refine((v) => !/[\0\r\n]/.test(v));
const quietTime = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/).default('');
const duration = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER / 1000);
export const ruleMetrics = ['temperature', 'memoryPercent', 'gpuUtil', 'cpuUsage', 'offline', 'occupiedIdle'] as const;
export type RuleMetric = typeof ruleMetrics[number];
export const alertRuleSchema = z.object({
  name: ruleName.default(''), metric: z.enum(ruleMetrics), direction: z.enum(['above', 'below']).default('above'),
  threshold: z.number().finite().optional(), recovery: z.number().finite().optional(),
  durationSeconds: duration.default(30), cooldownSeconds: duration.default(300),
  quietStart: quietTime, quietEnd: quietTime, enabled: z.boolean().default(true),
}).transform((value) => ({
  ...value, name: value.name || value.metric,
  // Offline observations are binary. Older clients saved the temperature defaults for every metric.
  ...(value.metric === 'offline' ? { direction: 'above' as const, threshold: 1, recovery: 0 } : {}),
})).superRefine((v, ctx) => {
  const invalid = (key: string) => ctx.addIssue({ code: 'custom', path: [key], message: 'Invalid rule value' });
  if (Boolean(v.quietStart) !== Boolean(v.quietEnd)) invalid(v.quietStart ? 'quietEnd' : 'quietStart');
  if (v.metric === 'offline') return;
  const { threshold, recovery } = v;
  const max = v.metric === 'temperature' ? 150 : 100;
  if (threshold == null || threshold < 0 || threshold > max || (v.metric === 'occupiedIdle' && threshold === 0)) invalid('threshold');
  if (recovery == null || recovery < 0 || recovery > max || (v.metric === 'occupiedIdle' && recovery === 100)) invalid('recovery');
  if (threshold == null || recovery == null || v.metric === 'occupiedIdle') return;
  if (v.direction === 'below' ? recovery < threshold : recovery > threshold) invalid('recovery');
});
export const gpuWatchSchema = z.object({
  model: ruleName.default(''), minFreeGiB: z.number().finite().nonnegative(),
  durationSeconds: duration.max(86400).default(30), enabled: z.boolean().default(true),
});
export const commandTemplateSchema = z.object({
  name: ruleName.default(''), command: z.string().max(65536).refine((v) => !!v.trim() && !v.includes('\0')),
}).transform((v) => ({ ...v, name: v.name || 'Command' }));
