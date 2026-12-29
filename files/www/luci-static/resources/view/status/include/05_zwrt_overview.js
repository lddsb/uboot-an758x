'use strict';
'require baseclass';
'require fs';
'require rpc';
'require network';
'require uci';

/*
 * HG5582A 家庭网络总览（G7615TV2-XG / MaoFan 风格）
 *
 * 数据来源（均为本机已有 ubus / 现有 PON 工具，不新增后台进程）：
 *   - /usr/sbin/ponctl status --json     PON O1-O5、光功率、温度、偏置、计数
 *   - /usr/bin/pondctl status --line ... OMCI 认证 / 通道状态
 *   - /etc/config/pon                    线路模式、SN、LOID
 *   - luci.getRealtimeStats              网速趋势
 *   - network.getHostHints()             在线主机（DHCP/ARP/邻居聚合）
 *   - network.device status              物理网口状态
 *   - system.info / luci.getCPUInfo / luci.getTempInfo
 */

const callStats = rpc.declare({
	object: 'luci', method: 'getRealtimeStats',
	params: [ 'mode', 'device' ], expect: { result: [] }
});
const callSysInfo = rpc.declare({ object: 'system', method: 'info', expect: {} });
const callCPUInfo = rpc.declare({ object: 'luci', method: 'getCPUInfo', expect: {} });
const callTempInfo = rpc.declare({ object: 'luci', method: 'getTempInfo', expect: {} });
const callDevStatus = rpc.declare({
	object: 'network.device', method: 'status',
	params: [ 'name' ], expect: { '': {} }
});

const PORTS = [
	{ name: 'lan1', label: 'LAN1', hint: '2.5G' },
	{ name: 'lan2', label: 'LAN2', hint: '1G' },
	{ name: 'lan3', label: 'LAN3', hint: '1G' },
	{ name: 'lan4', label: 'LAN4', hint: '1G' },
	{ name: 'pon0', label: 'PON', hint: '光口' }
];

const MAX_POINTS = 40;
const speedHist = { down: [], up: [] };
let cssInjected = false;

function ensureCSS() {
	if (cssInjected)
		return;
	cssInjected = true;
	const css = document.createElement('style');
	css.setAttribute('data-hg5582a-overview', '1');
	css.textContent = [
		'.zw-overview{font-size:14px}',
		'.zw-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(128px,1fr));gap:10px;margin:2px 0 12px}',
		'.zw-kpi{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:12px 14px;box-shadow:0 1px 3px rgba(0,0,0,.04);min-width:0}',
		'.zw-kpi .v{font-size:22px;font-weight:700;line-height:1.15;color:var(--active_color,#5ea69b);font-variant-numeric:tabular-nums;word-break:break-word}',
		'.zw-kpi .v.ok{color:#16a34a}.zw-kpi .v.warn{color:#d97706}.zw-kpi .v.err{color:#dc2626}',
		'.zw-kpi .k{font-size:12px;color:var(--text-color-low,#64748b);margin-top:4px;line-height:1.3}',
		'.zw-kpi .s{font-size:11px;color:var(--text-color-low,#94a3b8);margin-top:2px;line-height:1.3}',
		'.zw-sysbar{display:flex;flex-wrap:wrap;gap:8px 18px;background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:10px 14px;margin:0 0 12px;box-shadow:0 1px 3px rgba(0,0,0,.04)}',
		'.zw-sysitem{font-size:12px;color:var(--text-color-medium,#475569);white-space:nowrap}',
		'.zw-sysitem b{color:var(--text-color-high,#1e293b);font-weight:600;font-variant-numeric:tabular-nums}',
		'.zw-pon-card{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:12px 14px;margin:0 0 14px;box-shadow:0 1px 3px rgba(0,0,0,.04)}',
		'.zw-pon-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}',
		'.zw-pon-hd .tt{font-weight:600;font-size:14px}',
		'.zw-pill{display:inline-block;font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:rgba(94,166,155,.15);color:var(--active_color,#5ea69b)}',
		'.zw-pill.ok{background:rgba(22,163,74,.14);color:#15803d}',
		'.zw-pill.warn{background:rgba(217,119,6,.14);color:#b45309}',
		'.zw-pill.err{background:rgba(220,38,38,.14);color:#b91c1c}',
		'.zw-pon-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 14px}',
		'.zw-kv{display:flex;flex-direction:column;gap:2px;min-width:0;padding:6px 8px;border-radius:8px;background:var(--badgebg_color,#f8fafc)}',
		'.zw-kv .k{font-size:11px;color:var(--text-color-low,#94a3b8)}',
		'.zw-kv .v{font-size:13px;font-weight:600;color:var(--text-color-high,#1e293b);word-break:break-all;font-variant-numeric:tabular-nums}',
		'.zw-chart{background:var(--sectionbg_color,#fff);border:1px solid var(--border_color,#e5e7eb);border-radius:12px;padding:12px 14px;margin:0 0 14px}',
		'.zw-chart-hd{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 12px;margin-bottom:8px}',
		'.zw-chart-tt{font-weight:600;font-size:14px}',
		'.zw-legend{display:flex;gap:12px;font-size:12px;align-items:center;flex-wrap:wrap}',
		'.zw-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;vertical-align:middle}',
		'.zw-chart svg{display:block;width:100%;height:120px;overflow:visible}',
		'.zw-chart .grid{stroke:var(--border_color,#e5e7eb);stroke-width:1;stroke-dasharray:3 3}',
		'.zw-chart .axisfill{fill:var(--text-color-low,#94a3b8);font-size:10px}',
		'.zw-sub{font-weight:600;font-size:14px;margin:14px 0 8px;display:flex;align-items:center;gap:8px}',
		'.zw-tblwrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}',
		'.zw-table{width:100%;border-collapse:collapse;font-size:13px;min-width:380px}',
		'.zw-table th,.zw-table td{padding:7px 8px;text-align:left;border-bottom:1px solid var(--cbiline_color,#f1f5f9);white-space:nowrap}',
		'.zw-table th{font-size:12px;color:var(--text-color-low,#64748b);font-weight:600;border-bottom:1px solid var(--border_color,#e5e7eb)}',
		'.zw-table tr:last-child td{border-bottom:none}',
		'.zw-tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:6px;background:var(--badgebg_color,#f1f5f9);color:var(--text-color-medium,#475569);white-space:nowrap}',
		'.zw-tag.wired{background:rgba(100,116,139,.15);color:#475569}',
		'.zw-muted{color:var(--text-color-low,#94a3b8)}',
		'.zw-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}',
		'.zw-ip{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}',
		'.zw-ports{display:flex;flex-wrap:wrap;gap:8px}',
		'.zw-port{display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:5px 10px;border:1px solid var(--border_color,#e5e7eb);border-radius:8px;background:var(--sectionbg_color,#fff)}',
		'.zw-port i{width:7px;height:7px;border-radius:50%;display:inline-block;background:#94a3b8}',
		'.zw-port.up i{background:#16a34a}',
		'.zw-port b{font-weight:600;color:var(--text-color-high,#1e293b)}',
		'.zw-port span{color:var(--text-color-low,#94a3b8)}',
		'@media screen and (max-width:700px){',
		'  .zw-kpis{grid-template-columns:repeat(2,1fr);gap:8px}',
		'  .zw-kpi{padding:10px 12px}',
		'  .zw-kpi .v{font-size:20px}',
		'  .zw-chart svg{height:100px}',
		'  .zw-table{min-width:0}',
		'  .zw-table th,.zw-table td{padding:6px 4px;font-size:12px}',
		'  .zw-col-opt{display:none}',
		'}',
		'@media screen and (max-width:400px){',
		'  .zw-kpi .v{font-size:18px}',
		'  .zw-sysitem{font-size:11px}',
		'}'
	].join('\n');
	document.head.appendChild(css);
}

function niceRate(mbps) {
	if (mbps == null || !Number.isFinite(mbps))
		return '?';
	if (mbps >= 1000)
		return (mbps / 1000).toFixed(2) + ' Gbps';
	if (mbps >= 1)
		return mbps.toFixed(1) + ' Mbps';
	return (mbps * 1000).toFixed(0) + ' Kbps';
}

function niceBytes(kb) {
	if (kb == null || !Number.isFinite(Number(kb)))
		return '?';
	kb = Number(kb);
	if (kb >= 1024 * 1024)
		return (kb / 1024 / 1024).toFixed(2) + ' GiB';
	if (kb >= 1024)
		return (kb / 1024).toFixed(1) + ' MiB';
	return kb.toFixed(0) + ' KiB';
}

function uptimeStr(sec) {
	sec = Number(sec) || 0;
	const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	return (d ? d + '天 ' : '') + h + '小时 ' + m + '分';
}

function modeLabel(mode) {
	switch (mode) {
	case 'gpon': return 'GPON';
	case 'xgpon': return 'XG-PON';
	case 'xgspon': return 'XGS-PON';
	case 'epon-1g': return 'EPON 1G';
	case 'epon-10g-1g': return '10G-EPON 10G/1G';
	case 'epon-10g-10g': return '10G-EPON 10G/10G';
	default: return mode ? String(mode).toUpperCase() : '-';
	}
}

function onuStateLabel(state) {
	switch (state) {
	case 'O1': return 'O1 初始';
	case 'O2_3': return 'O2-3 序列号';
	case 'O4': return 'O4 测距';
	case 'O5': return 'O5 运行';
	case 'O7': return 'O7 紧急停止';
	default: return state || '-';
	}
}

function lifecycleLabel(v) {
	switch (v) {
	case 'stopped': return '已停止';
	case 'wait-optical-signal': return '等待光信号';
	case 'pma-configured': return 'PMA 已配置';
	case 'wait-line-sync': return '等待线路同步';
	case 'protocol-activating': return '协议激活中';
	case 'operational': return '运行中';
	case 'error': return '错误';
	default: return v || '-';
	}
}

function authLabel(v) {
	switch (v) {
	case 'accepted': return '已认证';
	case 'pending': return '认证中';
	case 'not-authenticated': return '未认证';
	case 'loid-not-found': return 'LOID 不存在';
	case 'password-mismatch': return 'LOID 密码错误';
	case 'loid-conflict': return 'LOID 冲突';
	case 'not-requested': return 'OLT 未要求认证';
	case 'not-reported': return '未上报';
	default: return v || '-';
	}
}

function fmtMetric(frontend, field, digits, unit) {
	if (!frontend || frontend.error)
		return '读取失败';
	if (!Object.prototype.hasOwnProperty.call(frontend, field))
		return '不支持';
	const n = Number(frontend[field]);
	return Number.isFinite(n) ? n.toFixed(digits) + ' ' + unit : '-';
}

function kv(k, v) {
	return E('div', { class: 'zw-kv' }, [
		E('span', { class: 'k' }, k),
		E('span', { class: 'v' }, (v == null || v === '') ? '-' : String(v))
	]);
}

function stateTone(pon) {
	const reg = (pon.snapshot && pon.snapshot.registration) || {};
	const dp = (pon.snapshot && pon.snapshot.datapath) || {};
	const s = String(reg.onu_state || '');
	if (/^O5/.test(s) || dp.service_ready === true)
		return 'ok';
	if (/^O[2346]/.test(s))
		return 'warn';
	return 'err';
}

function renderKPI(pon, hosts, dn, up) {
	const reg = (pon.snapshot && pon.snapshot.registration) || {};
	const front = (pon.snapshot && pon.snapshot.frontend) || {};
	const tone = stateTone(pon);
	const stateText = onuStateLabel(reg.onu_state);
	const hostCount = Object.keys(hosts).length;
	return E('div', { class: 'zw-kpis' }, [
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v' }, String(hostCount)),
			E('div', { class: 'k' }, '在线设备总数'),
			E('div', { class: 's' }, 'DHCP / ARP 聚合')
		]),
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v ' + tone }, stateText),
			E('div', { class: 'k' }, 'PON 状态'),
			E('div', { class: 's' }, modeLabel(pon.mode) + ' · ' + pon.device)
		]),
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v' }, fmtMetric(front, 'rx_power_dbm', 2, 'dBm')),
			E('div', { class: 'k' }, '接收光功率'),
			E('div', { class: 's' }, 'RX')
		]),
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v' }, fmtMetric(front, 'tx_power_dbm', 2, 'dBm')),
			E('div', { class: 'k' }, '发射光功率'),
			E('div', { class: 's' }, 'TX')
		]),
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v' }, niceRate(dn)),
			E('div', { class: 'k' }, '实时下行'),
			E('div', { class: 's' }, 'br-lan / pon0 吞吐')
		]),
		E('div', { class: 'zw-kpi' }, [
			E('div', { class: 'v' }, niceRate(up)),
			E('div', { class: 'k' }, '实时上行'),
			E('div', { class: 's' }, 'br-lan / pon0 吞吐')
		])
	]);
}

function renderSysBar(sys, temp, cpuinfo) {
	const mem = (sys && sys.memory) || {};
	const root = (sys && sys.root) || {};
	const usedMem = mem.total && mem.available != null ? (mem.total - mem.available) / 1048576 : null;
	const totMem = mem.total ? mem.total / 1048576 : null;
	const usedRoot = root.total && root.avail != null ? (root.total - root.avail) : null;
	const totRoot = root.total || null;
	const cpuStr = (cpuinfo && cpuinfo.cpuinfo) || '';
	const m = cpuStr.match(/x\s*(\d+)/i);
	const cores = m ? Math.max(1, parseInt(m[1], 10)) : 4;
	const items = [];
	if (sys && sys.uptime != null)
		items.push([ '运行时间', uptimeStr(sys.uptime) ]);
	if (temp && temp.tempinfo)
		items.push([ '温度', String(temp.tempinfo).replace(/^CPU:\s*/, '') ]);
	if (usedMem != null && totMem != null)
		items.push([ '内存', usedMem.toFixed(0) + ' / ' + totMem.toFixed(0) + ' MiB' ]);
	if (usedRoot != null && totRoot != null)
		items.push([ '存储', niceBytes(usedRoot) + ' / ' + niceBytes(totRoot) ]);
	if (sys && Array.isArray(sys.load)) {
		const pcts = sys.load.map(x => Math.min(999, Math.round(x / 65536 / cores * 100)) + '%');
		items.push([ '负载', pcts.join(' / '), '1/5/15 分钟平均负载，按 ' + cores + ' 核折算为百分比' ]);
	}
	return E('div', { class: 'zw-sysbar' }, items.map(([ k, v, title ]) =>
		E('span', { class: 'zw-sysitem', title: title || null }, [ k + ' ', E('b', {}, v) ])
	));
}

function renderPonCard(pon) {
	const snap = pon.snapshot || {};
	const line = snap.line || {}, front = snap.frontend || {}, reg = snap.registration || {};
	const dp = snap.datapath || {}, proto = pon.proto || {};
	const tone = stateTone(pon);
	const loid = (pon.omci && pon.omci.loid) || pon.section.registration_id || '';
	const sn = pon.section.serial_number || '板级默认';
	const items = [
		kv('线路模式', modeLabel(line.active_mode || line.configured_mode || pon.mode)),
		kv('线路状态', lifecycleLabel(line.lifecycle)),
		kv('ONU 状态', onuStateLabel(reg.onu_state)),
		kv('注册认证', authLabel(proto.authentication_meaning || proto.authentication_status)),
		kv('OMCI 通道', proto.channel_available === true ? '在线' : (proto.channel_available === false ? '离线' : '-')),
		kv('业务通道', dp.service_ready === true ? '已就绪' : '未就绪'),
		kv('序列号 (SN)', sn),
		kv('LOID / 注册 ID', loid || '未配置'),
		kv('接收光功率', fmtMetric(front, 'rx_power_dbm', 2, 'dBm')),
		kv('发射光功率', fmtMetric(front, 'tx_power_dbm', 2, 'dBm')),
		kv('模块温度', fmtMetric(front, 'temperature_celsius', 1, '°C')),
		kv('偏置电流', fmtMetric(front, 'tx_bias_ma', 2, 'mA')),
		kv('供电电压', fmtMetric(front, 'voltage_volts', 3, 'V')),
		kv('校准状态', ({ ready: '已加载', missing: '缺失', invalid: '格式错误', 'not-required': '无需校准' })[front.calibration] || front.calibration || '-')
	];
	return E('div', { class: 'zw-pon-card' }, [
		E('div', { class: 'zw-pon-hd' }, [
			E('span', { class: 'tt' }, 'PON 光链路'),
			E('span', { class: 'zw-pill ' + tone }, onuStateLabel(reg.onu_state)),
			E('span', { class: 'zw-muted', style: 'font-size:12px' }, pon.device)
		]),
		E('div', { class: 'zw-pon-grid' }, items)
	]);
}

function renderChart() {
	const dn = speedHist.down, up = speedHist.up;
	const n = Math.max(dn.length, up.length);
	const W = 600, H = 120, pad = 6;
	const all = dn.concat(up).filter(x => Number.isFinite(x)).sort((a, b) => a - b);
	const p90 = all.length ? all[Math.min(all.length - 1, Math.floor(all.length * 0.9))] : 0;
	const maxV = Math.max(0.5, p90 * 1.4);
	function points(arr) {
		if (arr.length < 2)
			return '';
		const step = (W - pad * 2) / Math.max(1, n - 1);
		const off = n - arr.length;
		return arr.map((v, i) => {
			const frac = Math.max(0, Math.min(1, v / maxV));
			return ((pad + (off + i) * step).toFixed(1)) + ',' + ((H - pad - frac * (H - pad * 2)).toFixed(1));
		}).join(' ');
	}
	const SVGNS = 'http://www.w3.org/2000/svg';
	function S(tag, attrs) {
		const el = document.createElementNS(SVGNS, tag);
		for (const k in attrs)
			el.setAttribute(k, attrs[k]);
		return el;
	}
	const svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none' });
	const g = S('g', {});
	for (const p of [ 0.25, 0.5, 0.75 ]) {
		const y = (H - pad - p * (H - pad * 2)).toFixed(1);
		g.appendChild(S('line', { class: 'grid', x1: pad, y1: y, x2: W - pad, y2: y }));
	}
	svg.appendChild(g);
	const lineStyle = { fill: 'none', 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' };
	if (dn.length >= 2)
		svg.appendChild(S('polyline', Object.assign({}, lineStyle, { stroke: '#10b981', points: points(dn) })));
	if (up.length >= 2)
		svg.appendChild(S('polyline', Object.assign({}, lineStyle, { stroke: '#3b82f6', points: points(up) })));
	return E('div', { class: 'zw-chart' }, [
		E('div', { class: 'zw-chart-hd' }, [
			E('span', { class: 'zw-chart-tt' }, '网速趋势 · 实时吞吐'),
			E('span', { class: 'zw-legend' }, [
				E('span', {}, [ E('i', { class: 'zw-dot', style: 'background:#10b981' }), '下行 ' + niceRate(dn.length ? dn[dn.length - 1] : null) ]),
				E('span', {}, [ E('i', { class: 'zw-dot', style: 'background:#3b82f6' }), '上行 ' + niceRate(up.length ? up[up.length - 1] : null) ])
			])
		]),
		E('div', { style: 'position:relative' }, [
			E('span', { class: 'axisfill', style: 'position:absolute;left:2px;top:0' }, niceRate(maxV)),
			E('span', { class: 'axisfill', style: 'position:absolute;left:2px;bottom:0' }, '0'),
			svg
		]),
		E('div', { class: 'zw-muted', style: 'font-size:11px;margin-top:4px' },
			'定时采样 br-lan / pon0 接口累计流量差值，单位 Mbps，仅本机统计')
	]);
}

function hostName(h, mac) {
	const tail = (mac || '').replace(/[^0-9a-fA-F]/g, '').slice(-4).toUpperCase();
	if (h && h.name)
		return h.name;
	return tail ? '设备 · ' + tail : '未命名设备';
}

function hostIPs(h) {
	if (!h)
		return [];
	const list = [];
	(h.ipaddrs || h.ipv4 || []).forEach(ip => { if (ip) list.push(String(ip)); });
	(h.ip6addrs || []).forEach(ip => { if (ip && list.length < 3) list.push(String(ip)); });
	return list;
}

function renderHosts(hosts) {
	const rows = [];
	Object.keys(hosts || {}).sort().forEach(function(mac) {
		if (!/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(mac) || mac === '00:00:00:00:00:00')
			return;
		const h = hosts[mac] || {};
		const ips = hostIPs(h);
		rows.push(E('tr', {}, [
			E('td', {}, E('strong', {}, hostName(h, mac))),
			E('td', { class: 'zw-code' }, mac.toUpperCase()),
			E('td', {}, ips.length ? E('span', { class: 'zw-tag wired' }, ips.join(' · ')) : '-')
		]));
	});
	return E('div', {}, [
		E('div', { class: 'zw-sub' }, [ '在线主机', E('span', { class: 'zw-pill' }, String(rows.length)) ]),
		rows.length ? E('div', { class: 'zw-tblwrap' }, E('table', { class: 'zw-table' }, [
			E('thead', {}, E('tr', {}, [
				E('th', {}, '主机'), E('th', {}, 'MAC'), E('th', {}, 'IP 地址')
			])),
			E('tbody', {}, rows)
		])) : E('p', { class: 'zw-muted' }, '暂无在线主机')
	]);
}

function renderPorts(ports) {
	const cells = PORTS.map(function(p, i) {
		const s = (ports && ports[i]) || {};
		const up = s.up === true || s.carrier === true;
		let speed = '';
		if (up) {
			if (p.name === 'pon0') {
				speed = '在线';
			} else {
				const sp = Number(s.speed);
				speed = sp > 0 ? (sp >= 1000 ? (sp / 1000) + 'G' : sp + 'M') : '已连接';
			}
		} else {
			speed = '未连接';
		}
		return E('span', { class: 'zw-port' + (up ? ' up' : ''), title: p.name + ' · ' + p.hint }, [
			E('i'), E('b', {}, p.label), E('span', {}, p.hint + ' · ' + speed)
		]);
	});
	return E('div', {}, [
		E('div', { class: 'zw-sub' }, [ '物理网口' ]),
		E('div', { class: 'zw-ports' }, cells)
	]);
}

function sampleSpeed(arr) {
	if (!Array.isArray(arr) || arr.length < 2)
		return;
	for (let j = 1; j < arr.length; j++) {
		const a = arr[j - 1], b = arr[j];
		const dt = Number(b[0]) - Number(a[0]);
		if (!(dt > 0))
			continue;
		const drx = Math.max(0, Number(b[1]) - Number(a[1]));
		const dtx = Math.max(0, Number(b[3]) - Number(a[3]));
		speedHist.down.push(drx * 8 / dt / 1e6);
		speedHist.up.push(dtx * 8 / dt / 1e6);
	}
	if (speedHist.down.length > MAX_POINTS) speedHist.down = speedHist.down.slice(-MAX_POINTS);
	if (speedHist.up.length > MAX_POINTS) speedHist.up = speedHist.up.slice(-MAX_POINTS);
}

function loadPon() {
	return uci.load('pon').then(function() {
		const lines = uci.sections('pon', 'xpon') || [];
		const section = lines[0] || {};
		const device = section.device || 'pon0';
		const mode = section.mode || '';
		const omci = (uci.sections('pon', 'omci') || [])[0] || null;
		const jobs = [
			L.resolveDefault(fs.exec_direct('/usr/sbin/ponctl', [ '--device', device, 'status', '--json' ]), null),
			(omci && mode.indexOf('epon-') !== 0)
				? L.resolveDefault(fs.exec_direct('/usr/bin/pondctl', [ 'status', '--line', omci.line || 'line0' ]), null)
				: Promise.resolve(null)
		];
		return Promise.all(jobs).then(function(res) {
			let snapshot = null, proto = null;
			try { snapshot = res[0] ? JSON.parse(res[0]) : null; } catch (e) {}
			try { proto = res[1] ? JSON.parse(res[1]) : null; } catch (e) {}
			return { device: device, section: section, mode: mode, omci: omci, snapshot: snapshot, proto: proto };
		});
	}).catch(function() {
		return { device: 'pon0', section: {}, mode: '', omci: null, snapshot: null, proto: null };
	});
}

return baseclass.extend({
	title: '家庭网络总览',
	load: function() {
		ensureCSS();
		return Promise.all([
			loadPon(),
			L.resolveDefault(callStats('interface', 'br-lan'), null),
			L.resolveDefault(callStats('interface', 'pon0'), null),
			L.resolveDefault(network.getHostHints(), null),
			L.resolveDefault(callSysInfo(), null),
			L.resolveDefault(callTempInfo(), null),
			L.resolveDefault(callCPUInfo(), {}),
			Promise.all(PORTS.map(function(p) { return L.resolveDefault(callDevStatus(p.name), {}); }))
		]).then(function(res) {
			const brlan = res[1], pon = res[2];
			sampleSpeed(brlan && brlan.length >= 2 ? brlan : pon);
			const hints = res[3];
			return {
				pon: res[0] || {},
				hosts: (hints && hints.hosts) ? hints.hosts : {},
				sys: res[4],
				temp: res[5],
				cpuinfo: res[6],
				ports: res[7] || []
			};
		});
	},
	render: function(data) {
		const pon = (data && data.pon) || {};
		const hosts = (data && data.hosts) || {};
		const dn = speedHist.down.length ? speedHist.down[speedHist.down.length - 1] : null;
		const up = speedHist.up.length ? speedHist.up[speedHist.up.length - 1] : null;
		return E('div', { class: 'zw-overview' }, [
			renderKPI(pon, hosts, dn, up),
			renderSysBar(data && data.sys, data && data.temp, data && data.cpuinfo),
			renderPonCard(pon),
			renderChart(),
			renderHosts(hosts),
			renderPorts(data && data.ports)
		]);
	}
});
