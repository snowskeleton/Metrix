<script lang="ts">
  import { num } from '../lib/format';

  let { rows, metric, granularity }: { rows: { period: string; users: number; sessions: number; events: number }[]; metric: 'users' | 'sessions' | 'events'; granularity: string } = $props();
  const W = 800, H = 220, PAD = { l: 38, r: 8, t: 10, b: 24 };
  let hover = $state<number | null>(null);

  const max = $derived(Math.max(1, ...rows.map((r) => r[metric])));
  const bw = $derived((W - PAD.l - PAD.r) / Math.max(rows.length, 1));
  const label = (p: string) => {
    const d = new Date(p);
    return granularity === 'hour' ? d.toLocaleTimeString(undefined, { hour: 'numeric' }) : granularity === 'month' ? d.toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  const ticks = $derived([0, 0.5, 1].map((f) => Math.round(max * f)));
  const every = $derived(Math.max(1, Math.ceil(rows.length / 10)));
</script>

<svg viewBox={`0 0 ${W} ${H}`} style="width: 100%; height: auto" role="img" aria-label="Chart of {metric} over time">
  {#each ticks as t}
    {@const y = PAD.t + (H - PAD.t - PAD.b) * (1 - t / max)}
    <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="var(--border)" />
    <text x={PAD.l - 6} {y} text-anchor="end" dominant-baseline="middle" font-size="10" fill="var(--muted)">{num(t)}</text>
  {/each}
  {#each rows as r, i}
    {@const h = (H - PAD.t - PAD.b) * (r[metric] / max)}
    <rect role="presentation" x={PAD.l + i * bw + 1} y={H - PAD.b - h} width={Math.max(bw - 2, 1)} height={Math.max(h, r[metric] ? 1 : 0)} rx="2" fill="var(--accent)" opacity={hover === null || hover === i ? 1 : 0.45} onmouseenter={() => (hover = i)} onmouseleave={() => (hover = null)} />
    <rect role="presentation" x={PAD.l + i * bw} y={PAD.t} width={bw} height={H - PAD.t - PAD.b} fill="transparent" onmouseenter={() => (hover = i)} onmouseleave={() => (hover = null)} />
    {#if i % every === 0}<text x={PAD.l + i * bw + bw / 2} y={H - 8} text-anchor="middle" font-size="10" fill="var(--muted)">{label(r.period)}</text>{/if}
  {/each}
  {#if hover !== null && rows[hover]}
    {@const r = rows[hover]!}
    {@const tx = Math.min(Math.max(PAD.l + hover * bw + bw / 2, 90), W - 90)}
    <g transform={`translate(${tx}, ${PAD.t + 4})`} pointer-events="none">
      <rect x="-84" y="0" width="168" height="50" rx="6" fill="var(--panel)" stroke="var(--border)" />
      <text x="-76" y="14" font-size="11" fill="var(--muted)">{new Date(r.period).toLocaleString(undefined, { dateStyle: 'medium', ...(granularity === 'hour' ? { timeStyle: 'short' } : {}), timeZone: granularity === 'hour' ? undefined : 'UTC' })}</text>
      <text x="-76" y="28" font-size="11" fill="var(--text)">Users {num(r.users)} · Sessions {num(r.sessions)}</text>
      <text x="-76" y="42" font-size="11" fill="var(--text)">Events {num(r.events)}</text>
    </g>
  {/if}
</svg>
