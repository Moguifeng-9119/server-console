import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Bell, ListFilter } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { alertRuleSchema, gpuWatchSchema, ruleMetrics, type RuleMetric } from '../research/schema';
import type { AlertRule, GpuWatch, WorkbenchEvent } from '../workbench-types';

type Props = {
  watches: GpuWatch[];
  rules: AlertRule[];
  events: WorkbenchEvent[];
  change: (operation: string, values: Record<string, unknown>) => Promise<void>;
};

const defaults: Record<RuleMetric, [number, number]> = {
  temperature: [85, 80], memoryPercent: [90, 80], gpuUtil: [95, 85], cpuUsage: [90, 80],
  offline: [1, 0], occupiedIdle: [10, 50],
};

function ReminderForm({ change }: Pick<Props, 'change'>) {
  const { t } = useTranslation();
  const { register, handleSubmit, formState: { errors } } = useForm({
    resolver: zodResolver(gpuWatchSchema),
    defaultValues: { model: '', minFreeGiB: 40, durationSeconds: 30 },
  });
  return <form className="workcenter-form" noValidate onSubmit={handleSubmit((data) => change('watchSave', data))}>
    <label className="wide">{t('features.gpuModel')}
      <input maxLength={120} {...register('model')} />
      {errors.model && <small role="alert">{t('research.invalidField')}</small>}
    </label>
    <label>{t('features.freeGiB')}
      <input type="number" min="0" step="any" required aria-invalid={!!errors.minFreeGiB} {...register('minFreeGiB', { valueAsNumber: true })} />
      {errors.minFreeGiB && <small role="alert">{t('research.invalidField')}</small>}
    </label>
    <label>{t('features.durationSeconds')}
      <input type="number" min="0" max="86400" required aria-invalid={!!errors.durationSeconds} {...register('durationSeconds', { valueAsNumber: true })} />
      {errors.durationSeconds && <small role="alert">{t('research.invalidField')}</small>}
    </label>
    <button className="btn primary wide">{t('features.addReminder')}</button>
  </form>;
}

function RuleForm({ change }: Pick<Props, 'change'>) {
  const { t } = useTranslation();
  const { register, handleSubmit, watch, setValue, clearErrors, formState: { errors } } = useForm({
    resolver: zodResolver(alertRuleSchema), shouldUnregister: true,
    defaultValues: { name: '', metric: 'temperature', threshold: 85, recovery: 80, direction: 'above',
      durationSeconds: 30, cooldownSeconds: 300, quietStart: '', quietEnd: '' },
  });
  const metric = watch('metric') || 'temperature';
  const idle = metric === 'occupiedIdle', unit = metric === 'temperature' ? '°C' : '%';
  const numberInput = (key: 'threshold' | 'recovery' | 'durationSeconds' | 'cooldownSeconds', title: string) =>
    <label>{title}
      <input type="number" required min="0" step="any" aria-invalid={!!errors[key]} {...register(key, { valueAsNumber: true })} />
      {errors[key] && <small role="alert">{t(key === 'recovery' && !idle ? 'features.ruleRecoveryHint' : 'research.invalidField')}</small>}
    </label>;
  return <form className="workcenter-form" noValidate onSubmit={handleSubmit((data) => change('ruleSave', data))}>
    <label>{t('features.name')}
      <input maxLength={120} placeholder={t('features.' + metric)} {...register('name')} />
      {errors.name && <small role="alert">{t('research.invalidField')}</small>}
    </label>
    <label>{t('features.metric')}
      <select {...register('metric', { onChange: (e) => {
        const [threshold, recovery] = defaults[e.target.value as RuleMetric];
        setValue('direction', 'above'); setValue('threshold', threshold); setValue('recovery', recovery);
        clearErrors(['direction', 'threshold', 'recovery']);
      } })}>
        {ruleMetrics.map((key) => <option key={key} value={key}>{t('features.' + key)}</option>)}
      </select>
    </label>
    {metric === 'offline' ? <p className="note wide">{t('features.offlineRuleHint')}</p> : <>
      {idle ? <p className="note wide">{t('features.occupiedIdleNote')}</p> :
        <label className="wide">{t('features.condition')}
          <select {...register('direction', { onChange: () => {
            const [first, second] = [watch('threshold'), watch('recovery')];
            setValue('threshold', second); setValue('recovery', first); clearErrors(['threshold', 'recovery']);
          } })}>
            <option value="above">{t('features.' + metric)} ≥</option>
            <option value="below">{t('features.' + metric)} ≤</option>
          </select>
        </label>}
      {numberInput('threshold', idle ? t('features.gpuUtil') + ' < (%)' : t('features.threshold') + ' (' + unit + ')')}
      {numberInput('recovery', idle ? t('features.memoryPercent') + ' > (%)' : t('features.recovery') + ' (' + unit + ')')}
    </>}
    {numberInput('durationSeconds', t('features.durationSeconds'))}
    {numberInput('cooldownSeconds', t('features.cooldown'))}
    {(['quietStart', 'quietEnd'] as const).map((key) => <label key={key}>{t('features.' + key)}
      <input type="time" {...register(key)} aria-invalid={!!errors[key]} />
      {errors[key] && <small role="alert">{t('features.quietPair')}</small>}
    </label>)}
    <button className="btn primary wide">{t('features.addRule')}</button>
  </form>;
}

export default function AlertRules({ watches, rules, events, change }: Props) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(25);
  const controls = (kind: 'rule' | 'watch', item: GpuWatch | AlertRule) => {
    const fired = 'firedAt' in item && item.firedAt;
    const status = item.enabled ? 'features.enabled' : fired ? 'features.fired' : 'features.notificationReason.disabled';
    return <div className="workcenter-actions">
      <span>{t(status)}</span>
      <button type="button" className="btn mini" onClick={() => void change(kind + 'Enabled', { id: item.id, enabled: !item.enabled })}>
        {t(item.enabled ? 'features.pause' : 'features.resume')}
      </button>
      <button type="button" className="btn mini" onClick={() => void change(kind + 'Delete', { id: item.id })}>{t('features.remove')}</button>
    </div>;
  };
  const condition = (rule: AlertRule) => {
    if (rule.metric === 'offline') return t('features.offline');
    if (rule.metric === 'occupiedIdle') return t('features.gpuUtil') + ' < ' + rule.threshold + '% · ' + t('features.memoryPercent') + ' > ' + rule.recovery + '%';
    const unit = rule.metric === 'temperature' ? '°C' : '%';
    return t('features.' + rule.metric) + (rule.direction === 'below' ? ' ≤ ' : ' ≥ ') + rule.threshold + unit;
  };
  return <>
    <div className="workcenter-grid alert-rules">
      <article className="card"><h2><Bell size={17} />{t('features.gpuReminder')}</h2>
        <ReminderForm change={change} />
        {watches.map((item) => <div className="rule-entry" key={item.id}>
          <span>{item.model || 'GPU'} ≥ {item.minFreeGiB} GiB · {item.durationSeconds}s</span>
          {controls('watch', item)}
        </div>)}
      </article>
      <article className="card"><h2><ListFilter size={17} />{t('features.alertRules')}</h2>
        <RuleForm change={change} />
        {rules.map((item) => <div className="rule-entry" key={item.id}>
          <span>{item.name !== item.metric && <strong>{item.name} · </strong>}{condition(item)} · {item.durationSeconds}s</span>
          {controls('rule', item)}
        </div>)}
      </article>
    </div>
    <article className="card rule-events"><h2>{t('features.events')}</h2>
      {events.slice(0, limit).map((event) => <p key={event.id}>
        <time>{new Date(event.at).toLocaleString()}</time> · <b>{event.title}</b> {event.body}
      </p>)}
      {events.length > limit && <button type="button" className="btn" onClick={() => setLimit(limit + 25)}>{t('research.more')}</button>}
    </article>
  </>;
}
