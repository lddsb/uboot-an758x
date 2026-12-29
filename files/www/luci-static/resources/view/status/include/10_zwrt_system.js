'use strict';
'require baseclass';
'require rpc';
'require uci';

/*
 * ZWRT 系统概览（MaoFan 风格，替代原厂 10_system.js 的键值长表）
 * 放在 status/include 并通过白名单版 status/index.js 加载，纯 overlay，不动 /rom。
 * 保留原厂全部字段，并成为 luci.getCPUUsage 的唯一调用方（避免多调用假 100%）。
 *
 * 数据来源（均为本机已有 ubus，无需新增 ACL）：
 *   - system.board / system.info         主机名/型号/固件/内核/内存/存储/运行时间/负载
 *   - luci.getCPUInfo / getCPUBench / getVersion / getUnixtime / getCPUUsage
 *   - luci.client-traffic summary / getFlowOffloadSummary  NPU / Flow 计数
 */
const callGetUnixtime = rpc.declare({ object: 'luci', method: 'getUnixtime', expect: { result: 0 } });
const callLuciVersion = rpc.declare({ object: 'luci', method: 'getVersion' });
const callSystemBoard = rpc.declare({ object: 'system', method: 'board' });
const callSystemInfo = rpc.declare({ object: 'system', method: 'info' });
const callCPUBench = rpc.declare({ object: 'luci', method: 'getCPUBench' });
const callCPUInfo = rpc.declare({ object: 'luci', method: 'getCPUInfo' });
const callCPUUsage = rpc.declare({ object: 'luci', method: 'getCPUUsage' });
const callTempInfo = rpc.declare({ object: 'luci', method: 'getTempInfo' });
const readZXFlows = rpc.declare({ object: 'luci.client-traffic', method: 'summary', expect: { '': {} } });
const readFlowSummary = rpc.declare({ object: 'luci', method: 'getFlowOffloadSummary', expect: { '': {} } });

let cssInjected = false;
function ensureCSS() {
	if (cssInjected)
		return;
	cssInjected = true;
	const css = document.createElement('style');
	css.setAttribute('data-zwrt-system', '1');
	css.textContent = [
		'.zws-hero{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:14px 16px;margin:2px 0 12px;box-shadow:0 1px 3px rgba(0,0,0,.04)}',
		'.zws-hero-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
		'.zws-model{font-size:17px;font-weight:700;color:var(--text-color-high,#1e293b)}',
		'.zws-host{font-size:12px;padding:2px 9px;border-radius:999px;background:rgba(94,166,155,.15);color:var(--active_color,#5ea69b);font-weight:600}',
		'.zws-sub{font-weight:600;font-size:14px;margin:14px 0 8px;display:flex;align-items:center;gap:8px}',
		'.zws-pill{display:inline-block;font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:rgba(94,166,155,.15);color:var(--active_color,#5ea69b)}',
		'.zws-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}',
		'.zws-card{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:12px 14px;box-shadow:0 1px 3px rgba(0,0,0,.04);min-width:0}',
		'.zws-card-tt{font-size:12px;font-weight:600;color:var(--text-color-low,#64748b);margin-bottom:8px}',
		'.zws-specs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 12px}',
		'.zws-card-single .zws-specs{grid-template-columns:1fr}',
		'.zws-spec{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;border-bottom:1px solid var(--cbiline_color,#f1f5f9);padding:3px 0;min-width:0}',
		'.zws-spec .k{color:var(--text-color-low,#94a3b8);white-space:nowrap}',
		'.zws-spec .v{color:var(--text-color-high,#1e293b);font-weight:600;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}',
		'.zws-meters{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:12px}',
		'.zws-meter{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:12px 14px;box-shadow:0 1px 3px rgba(0,0,0,.04)}',
		'.zws-mhd{display:flex;justify-content:space-between;font-size:12px;margin-bottom:6px}',
		'.zws-mhd .k{color:var(--text-color-low,#64748b)}',
		'.zws-mhd .v{font-weight:600;color:var(--text-color-high,#1e293b);font-variant-numeric:tabular-nums}',
		'.zws-bar{height:7px;border-radius:999px;background:var(--badgebg_color,#e5e7eb);overflow:hidden}',
		'.zws-bar>i{display:block;height:100%;border-radius:999px;background:var(--active_color,#5ea69b);transition:width .3s}',
		'.zws-bar>i.warn{background:#f59e0b}',
		'.zws-bar>i.hi{background:#ef4444}',
		'.zws-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:10px;margin-top:12px}',
		'.zws-kpi{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:10px 12px;box-shadow:0 1px 3px rgba(0,0,0,.04)}',
		'.zws-kpi .v{font-size:20px;font-weight:700;color:var(--active_color,#5ea69b);line-height:1.15;font-variant-numeric:tabular-nums}',
		'.zws-kpi .k{font-size:11px;color:var(--text-color-low,#64748b);margin-top:3px}',
		'@media screen and (max-width:700px){',
		'  .zws-grid,.zws-meters,.zws-specs{grid-template-columns:1fr;gap:8px}',
		'  .zws-specs{gap:3px}',
		'  .zws-hero{padding:12px}',
		'  .zws-card,.zws-meter{padding:10px 12px}',
		'  .zws-kpis{grid-template-columns:repeat(2,1fr);gap:8px}',
		'  .zws-kpi .v{font-size:18px}',
		'}'
	].join('\n');
	document.head.appendChild(css);
}

function niceBytes(kb) {
	if (kb == null || !Number.isFinite(Number(kb))) return '?';
	kb = Number(kb);
	if (kb >= 1024 * 1024) return (kb / 1024 / 1024).toFixed(2) + ' GiB';
	if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MiB';
	return kb.toFixed(0) + ' KiB';
}
function uptimeStr(sec) {
	sec = Number(sec) || 0;
	const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	return (d ? d + '天 ' : '') + h + '小时 ' + m + '分';
}
function meter(label, used, total) {
	if (used == null || !total) return '';
	const pct = Math.max(0, Math.min(100, Math.round(used / total * 100)));
	const cls = pct >= 90 ? 'hi' : (pct >= 75 ? 'warn' : '');
	return E('div', { class: 'zws-meter' }, [
		E('div', { class: 'zws-mhd' }, [
			E('span', { class: 'k' }, label),
			E('span', { class: 'v' }, niceBytes(used) + ' / ' + niceBytes(total) + ' (' + pct + '%)')
		]),
		E('div', { class: 'zws-bar' }, E('i', { class: cls, style: 'width:' + pct + '%' }))
	]);
}

function spec(k, v) {
	return E('div', { class: 'zws-spec' }, [
		E('span', { class: 'k' }, k),
		E('span', { class: 'v', title: String(v) }, String(v))
	]);
}

function card(title, specs, single) {
	return E('div', { class: 'zws-card' + (single ? ' zws-card-single' : '') }, [
		E('div', { class: 'zws-card-tt' }, title),
		E('div', { class: 'zws-specs' }, (specs || []).map(([ k, v ]) => spec(k, v)))
	]);
}

function zxFlowSummary(counts) {
	if (!counts || (counts.hw == null && counts.sw == null))
		return '';
	const label = counts.label || 'NPU';
	return ', ' + label + ': ' + (counts.hw || 0) + ', Flow: ' + (counts.sw || 0);
}

return baseclass.extend({
	title: _('系统'),
	load: function() {
		ensureCSS();
		return Promise.all([
			L.resolveDefault(callSystemBoard(), {}),
			L.resolveDefault(callSystemInfo(), {}),
			L.resolveDefault(callCPUBench(), {}),
			L.resolveDefault(callCPUInfo(), {}),
			L.resolveDefault(callCPUUsage(), {}),
			L.resolveDefault(callLuciVersion(), { revision: _('unknown version'), branch: 'LuCI' }),
			L.resolveDefault(callGetUnixtime(), 0),
			uci.load('system'),
			L.resolveDefault(readZXFlows(), {}).then(function(res) {
				if (res && (res.hw != null || res.sw != null))
					return res;
				return L.resolveDefault(readFlowSummary(), {});
			}),
			L.resolveDefault(callTempInfo(), {})
		]);
	},
	render: function(data) {
		const board = data[0] || {}, sys = data[1] || {}, bench = data[2] || {},
		      cpuinfo = data[3] || {}, cpuusage = data[4] || {}, luciver = data[5] || {},
		      unixtime = data[6], flowdata = data[8] || {}, temp = data[9] || {};
		const release = board.release || {};
		const firmware = [ release.description,
			release.revision && !(release.description || '').includes(release.revision) ? release.revision : null
		].filter(Boolean).join(' ');
		let datestr = null;
		if (unixtime) {
			const date = new Date(unixtime * 1000);
			const zn = (uci.get('system', '@system[0]', 'zonename') || 'UTC').replaceAll(' ', '_');
			try {
				datestr = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long', timeZone: zn }).format(date);
			} catch (e) {
				datestr = date.toLocaleString();
			}
		}
		// sys.load 为 65536 定点数，按 CPU 核数折算为负载率百分比（与总览状态条一致）
		const hwCpuStr = cpuinfo.cpuinfo || '';
		const cm = hwCpuStr.match(/x\s*(\d+)/i);
		const cores = cm ? Math.max(1, parseInt(cm[1], 10)) : 2;
		const load = Array.isArray(sys.load)
			? sys.load.map(x => Math.min(999, Math.round(x / 65536 / cores * 100)) + '%').join(' / ') : null;
		const cpuStr = (cpuusage.cpuusage != null ? cpuusage.cpuusage : '?') + zxFlowSummary(flowdata);
		const tempStr = temp.tempinfo ? String(temp.tempinfo).replace(/^CPU:\s*/, '') : null;
		const mem = sys.memory || {}, root = sys.root || {};
		const memUsed = mem.total && mem.available != null ? (mem.total - mem.available) / 1024 : null;
		const memTotal = mem.total ? mem.total / 1024 : null;
		const rootUsed = root.total && root.avail != null ? (root.total - root.avail) : null;

		const kpis = [];
		if (cpuStr) kpis.push([ cpuusage.cpuusage || '?', _('CPU 使用率 (%)') ]);
		if (tempStr) kpis.push([ tempStr, _('温度') ]);
		if (load) kpis.push([ load.split(' / ')[0], _('负载率 (1分)') ]);
		kpis.push([ sys.uptime ? uptimeStr(sys.uptime) : '-', _('运行时间') ]);

		const hwSpecs = [
			[ _('型号'), (board.model || '-') + (bench.cpubench || '') ],
			[ _('架构'), cpuinfo.cpuinfo || board.system || '-' ],
			[ _('目标平台'), cpuinfo.target || release.target || '-' ],
			[ _('主板'), board.board_name || '-' ],
			[ _('根文件系统'), board.rootfs_type || '-' ],
			[ _('内核版本'), board.kernel || '-' ]
		];
		const swSpecs = [
			[ _('固件版本'), firmware || '-' ],
			[ _('LuCI 分支'), luciver.branch || '-' ],
			[ _('LuCI 版本'), luciver.revision || '-' ],
			[ _('本地时间'), datestr || '-' ],
			[ _('CPU 使用率'), cpuStr ],
			[ _('平均负载'), load || '-' ]
		];

		return E('div', { class: 'zw-overview' }, [
			E('div', { class: 'zws-hero' }, [
				E('div', { class: 'zws-hero-top' }, [
					E('span', { class: 'zws-model' }, board.model || _('系统信息')),
					E('span', { class: 'zws-host' }, board.hostname || 'ZWRT')
				]),
				E('div', { class: 'zws-kpis' }, kpis.map(([ v, k ]) =>
					E('div', { class: 'zws-kpi' }, [
						E('div', { class: 'v' }, String(v)),
						E('div', { class: 'k' }, k)
					])
				))
			]),
			E('div', { class: 'zws-sub' }, [ _('硬件与系统'), E('span', { class: 'zws-pill' }, _('Hardware')) ]),
			E('div', { class: 'zws-grid' }, [
				card(_('硬件信息'), hwSpecs, true),
				card(_('固件与运行状态'), swSpecs, true)
			]),
			E('div', { class: 'zws-sub' }, [ _('资源占用'), E('span', { class: 'zws-pill' }, _('Resources')) ]),
			E('div', { class: 'zws-meters' }, [
				meter(_('内存'), memUsed, memTotal),
				meter(_('存储 (/overlay)'), rootUsed, root.total)
			].filter(Boolean))
		]);
	}
});
