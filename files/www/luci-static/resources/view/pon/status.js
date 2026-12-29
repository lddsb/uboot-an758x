// SPDX-License-Identifier: Apache-2.0
// ZWRT 风格 PON 管理页面（基于 PonWRT luci-app-pon，仅前端展示与交互）

'use strict';
'require dom';
'require fs';
'require poll';
'require uci';
'require ui';
'require view';
'require view.pon.nav as ponNav';

var CSS_ID = 'pon-pro-stylesheet';

function ensureCss() {
	if (document.getElementById(CSS_ID))
		return;
	var link = document.createElement('link');
	link.id = CSS_ID;
	link.rel = 'stylesheet';
	link.href = L.resource('view/pon/pon-pro.css') + '?v=4';
	document.head.appendChild(link);
}

function isEponMode(mode) {
	return (mode || '').indexOf('epon-') === 0;
}

function modeLabel(mode) {
	switch (mode) {
	case 'gpon': return 'GPON';
	case 'xgpon': return 'XG-PON';
	case 'xgspon': return 'XGS-PON';
	case 'epon-1g': return 'EPON 1G/1G';
	case 'epon-10g-1g': return '10G-EPON 10G/1G';
	case 'epon-10g-10g': return '10G-EPON 10G/10G';
	case 'none': return '未激活';
	default: return mode || '未激活';
	}
}

function getLineModes(item) {
	var line = item.line || {};
	var configured = line.configured_mode || item.section.mode || '';
	var active = line.active_mode;
	if (active === 'none')
		active = '';
	return {
		configured: configured,
		active: active,
		shown: active || configured,
		pending: line.mode_pending === true
	};
}

function displayBoolean(value) {
	if (value === true || value === 1 || value === '1')
		return '是';
	if (value === false || value === 0 || value === '0')
		return '否';
	return '未知';
}

function displayFrontendMetric(frontend, field, unit) {
	if (frontend.error)
		return '读取失败';
	if (!Object.prototype.hasOwnProperty.call(frontend, field))
		return '不支持';
	return Number(frontend[field]).toFixed(2) + ' ' + unit;
}

function displayLifecycle(value) {
	switch (value) {
	case 'stopped': return '已停止';
	case 'wait-optical-signal': return '等待光信号';
	case 'pma-configured': return 'PMA 已配置';
	case 'wait-line-sync': return '等待线路同步';
	case 'protocol-activating': return '协议激活中';
	case 'operational': return '运行中';
	case 'error': return '错误';
	default: return value || '未知';
	}
}

function displayMpcpState(value) {
	switch (value) {
	case 'wait': return '等待发现';
	case 'registering': return '等待 Discovery Gate';
	case 'register-request': return '已发送 Register Request';
	case 'register-pending': return '已收到 Register，等待 ACK';
	case 'registered': return '已注册';
	case 'denied': return '注册被拒绝';
	default: return value || '未知';
	}
}

function displayOnuState(value) {
	switch (value) {
	case 'O1': return 'O1 — 初始';
	case 'O2_3': return 'O2-3 — 序列号';
	case 'O4': return 'O4 — 测距';
	case 'O5': return 'O5 — 运行';
	case 'O7': return 'O7 — 紧急停止';
	default: return value || '未知';
	}
}

function displaySync(value) {
	if (value === 'not-applicable') return '不适用';
	switch (value) {
	case 'hunt': return '搜索';
	case 'pre-sync': return '预同步';
	case 'in-sync': return '已同步';
	case 're-sync': return '重新同步';
	default: return value || '未知';
	}
}

function displayAuthentication(value) {
	switch (value) {
	case 'not-requested': return 'OLT 未要求认证';
	case 'pending': return '认证中';
	case 'not-reported': return '未上报';
	case 'not-authenticated': return '未认证';
	case 'accepted': return '已认证';
	case 'loid-not-found': return 'LOID 不存在';
	case 'password-mismatch': return 'LOID 存在但密码错误';
	case 'loid-conflict': return 'LOID 已被其他 ONU 认证';
	case 'reserved-status': return '保留状态';
	default: return value || '未知';
	}
}

function displayBackendState(value) {
	switch (value) {
	case 'inactive': return 'PON 线路已停止';
	case 'waiting-for-gem': return '等待 GEM 配置';
	case 'waiting-for-alloc-id': return '等待 PLOAM 分配 Alloc-ID';
	case 'alloc-id-timeout': return 'PLOAM 未及时分配 Alloc-ID';
	case 'kernel-mapping-present': return '已有内核映射';
	case 'applied': return '已应用';
	case 'multiple-gems-unsupported': return '多条数据路径需要报文分类';
	case 'apply-failed': return '映射应用失败';
	case 'clear-failed': return '映射清除失败';
	default: return value || '未知';
	}
}

function displayCtcDiscovery(value) {
	switch (value) {
	case 'passive-wait': return '等待 CTC 发现';
	case 'version-offered': return '已提供 CTC 版本';
	case 'operational': return '运行中';
	default: return value || '未知';
	}
}

function displayVlanMode(value) {
	switch (value) {
	case 0: return '透传';
	case 1: return 'Tag';
	case 2: return '转换';
	case 3: return 'N:1 汇聚';
	case 4: return 'Trunk';
	default: return '未下发';
	}
}

function displayVlanIds(values) {
	return Array.isArray(values.vlan_ids) && values.vlan_ids.length > 0
		? values.vlan_ids.join(', ') : '未下发';
}

function displayOmciVlanIds(values) {
	if (Array.isArray(values.vlan_ids) && values.vlan_ids.length > 0)
		return values.vlan_ids.join(', ');
	if (values.data_path_all_vlans === true)
		return '任意 VLAN（透传）';
	return '未下发';
}

function displayMulticastVlanIds(values) {
	return Array.isArray(values.multicast_vlan_ids) && values.multicast_vlan_ids.length > 0
		? values.multicast_vlan_ids.join(', ') : '未下发';
}

function displayIgmpUpstreamVlanIds(values) {
	if (Array.isArray(values.igmp_upstream_vlan_ids) && values.igmp_upstream_vlan_ids.length > 0)
		return values.igmp_upstream_vlan_ids.join(', ');
	if (Array.isArray(values.igmp_upstream_tag_controls) &&
	    values.igmp_upstream_tag_controls.indexOf(0) >= 0)
		return '不修改';
	return '未下发';
}

function displayIgmpTagControl(values) {
	var labels = { 0: '透传', 1: '添加 Tag', 2: '替换 TCI', 3: '替换 VID' };
	return Array.isArray(values.igmp_upstream_tag_controls) &&
	       values.igmp_upstream_tag_controls.length > 0
		? values.igmp_upstream_tag_controls.map(function(value) {
			return labels[value] || String(value);
		}).join(', ')
		: '未下发';
}

function displayBroadcastKeys(values) {
	if (!values.enhanced_security)
		return '增强安全已关闭';
	return Array.isArray(values.broadcast_key_indexes) && values.broadcast_key_indexes.length > 0
		? 'Key 索引 ' + values.broadcast_key_indexes.join(', ') : '未下发';
}

function loadProtocolStatus(section, unavailable, invalid) {
	return L.resolveDefault(
		fs.exec_direct('/usr/bin/pondctl', [ 'status', '--line', section.line ]), null
	).then(function(output) {
		if (output == null)
			return { section: section, values: {}, error: unavailable };
		try {
			return { section: section, values: JSON.parse(output), error: null };
		} catch (exception) {
			return { section: section, values: {}, error: invalid };
		}
	});
}

function loadStatus() {
	var lines = uci.sections('pon', 'xpon'), lineByName = {};
	lines.forEach(function(section) { lineByName[section['.name']] = section; });

	var lineJobs = lines.map(function(section) {
		var device = section.device || '';
		if (!device)
			return Promise.resolve({ section: section, line: {}, error: '未配置设备' });
		return L.resolveDefault(fs.exec_direct('/usr/sbin/ponctl',
			[ '--device', device, 'status', '--json' ]), null).then(function(output) {
			var snapshot;
			try {
				snapshot = JSON.parse(output);
				if (snapshot.schema_version !== 1 || !snapshot.line)
					throw new Error('status schema');
			} catch (error) {
				return { section: section, line: {},
					error: output == null ? '设备不可用' : '状态响应无效' };
			}
			return {
				section: section,
				line: snapshot.line,
				frontend: snapshot.frontend || {},
				registration: snapshot.registration || {},
				datapath: snapshot.datapath || {},
				counters: snapshot.counters || {}
			};
		});
	});

	return Promise.all([
		Promise.all(lineJobs),
		Promise.all(uci.sections('pon', 'omci').filter(function(section) {
			var line = lineByName[section.line], mode = line ? line.mode || '' : '';
			return mode.indexOf('epon-') !== 0;
		}).map(function(section) {
			return loadProtocolStatus(section, '无法读取 OMCI 状态', 'OMCI 状态响应无效');
		})),
		Promise.all(uci.sections('pon', 'oam').filter(function(section) {
			var line = lineByName[section.line], mode = line ? line.mode || '' : '';
			return mode.indexOf('epon-') === 0;
		}).map(function(section) {
			return loadProtocolStatus(section, '无法读取 OAM 状态', 'OAM 状态响应无效');
		}))
	]).then(function(results) {
		return { lines: results[0], omci: results[1], oam: results[2] };
	});
}

function pill(tone, text) {
	return E('span', { class: 'pon-pill ' + tone }, text);
}

function kv(k, v) {
	return E('div', { class: 'pon-kv' }, [
		E('span', { class: 'k' }, k),
		E('span', { class: 'v' }, (v == null || v === '') ? '-' : String(v))
	]);
}

function kvGrid(rows) {
	return E('div', { class: 'pon-kv-grid' }, rows);
}

function ddmSpec(kind) {
	var specs = {
		rx: { title: '接收光功率', unit: 'dBm', digits: 2, min: -35, max: -2, safeMin: -28, safeMax: -8, warnMin: -30, warnMax: -6 },
		tx: { title: '发射光功率', unit: 'dBm', digits: 2, min: -4, max: 8, safeMin: 0.5, safeMax: 5.5, warnMin: -1, warnMax: 6.5 },
		bias: { title: '偏置电流', unit: 'mA', digits: 2, min: 0, max: 90, safeMin: 5, safeMax: 70, warnMin: 2, warnMax: 80 },
		temp: { title: '模块温度', unit: '°C', digits: 1, min: -10, max: 90, safeMin: 0, safeMax: 70, warnMin: -5, warnMax: 80 },
		vcc: { title: '供电电压', unit: 'V', digits: 3, min: 2.9, max: 3.7, safeMin: 3.13, safeMax: 3.47, warnMin: 3.05, warnMax: 3.55 }
	};
	return specs[kind];
}

function clamp(v, lo, hi) {
	return Math.max(lo, Math.min(hi, v));
}

function renderDdmGauge(kind, rawVal, frontendError) {
	var spec = ddmSpec(kind);
	var num = (rawVal === null || rawVal === undefined || rawVal === '') ? NaN : Number(rawVal);
	var hasVal = !frontendError && isFinite(num);
	var span = spec.max - spec.min;
	var safeLeft = ((spec.safeMin - spec.min) / span) * 100;
	var safeWidth = ((spec.safeMax - spec.safeMin) / span) * 100;
	var pct = hasVal ? clamp(((num - spec.min) / span) * 100, 0, 100) : 0;
	var tone = 'muted', badge = 'N/A';
	if (hasVal) {
		if (num >= spec.safeMin && num <= spec.safeMax) {
			tone = 'ok'; badge = '正常';
		} else if (num >= spec.warnMin && num <= spec.warnMax) {
			tone = 'warn'; badge = '临界';
		} else {
			tone = (kind === 'tx' && num <= -35) ? 'muted' : 'err';
			badge = (kind === 'rx' && num <= -35) ? '无信号' : ((kind === 'tx' && num <= -35) ? '关闭' : '告警');
		}
	}
	return E('div', { class: 'pon-gauge' }, [
		E('div', { class: 'pon-gauge-head' }, [
			E('span', { class: 'pon-gauge-name' }, spec.title),
			pill(tone, badge)
		]),
		E('div', { class: 'pon-gauge-value' }, [
			hasVal ? num.toFixed(spec.digits) : '--',
			E('span', { class: 'pon-gauge-unit' }, spec.unit)
		]),
		E('div', { class: 'pon-gauge-track' }, [
			E('div', { class: 'pon-gauge-safe', style: 'left:' + safeLeft.toFixed(1) + '%;width:' + safeWidth.toFixed(1) + '%;' }),
			hasVal ? E('div', { class: 'pon-gauge-fill is-' + tone, style: 'width:' + pct.toFixed(1) + '%;' }) : '',
			hasVal ? E('div', { class: 'pon-gauge-marker is-' + tone, style: 'left:' + pct.toFixed(1) + '%;' }) : ''
		]),
		E('div', { class: 'pon-gauge-range' }, [
			E('span', {}, String(spec.min) + ' ' + spec.unit),
			E('span', {}, '安全 ' + spec.safeMin + '..' + spec.safeMax),
			E('span', {}, String(spec.max) + ' ' + spec.unit)
		])
	]);
}

function renderGauges(frontend) {
	var f = frontend || {};
	var err = !!f.error;
	return E('div', { class: 'pon-kpis' }, [
		renderDdmGauge('rx', f.rx_power_dbm, err),
		renderDdmGauge('tx', f.tx_power_dbm, err),
		renderDdmGauge('temp', f.temperature_celsius, err),
		renderDdmGauge('bias', f.tx_bias_ma, err),
		renderDdmGauge('vcc', f.voltage_volts, err)
	]);
}

function renderDetailsTable(title, rows, instance) {
	return E('details', { class: 'pon-details', 'data-pon-details': instance }, [
		E('summary', {}, title),
		E('table', { class: 'table' }, rows)
	]);
}

function tableRow(label, value) {
	return E('tr', { class: 'tr' }, [
		E('td', { class: 'td left', style: 'width: 42%' }, label),
		E('td', { class: 'td left' }, (value == null || value === '') ? '未知' : String(value))
	]);
}

function renderOmciCard(item, mode) {
	var values = item.values || {};
	var rows = [
		kv('OMCI 通道在线', displayBoolean(values.channel_available)),
		kv('本地已配置 LOID', displayBoolean(values.loid_configured)),
		kv('LOID 认证', displayAuthentication(values.authentication_meaning)),
		kv('OLT 厂商 ID', values.olt_vendor_id),
		kv('OLT 设备 ID', values.olt_equipment_id),
		kv('OLT 版本', values.olt_version),
		kv('数据路径状态', displayBackendState(values.backend_state)),
		kv('Active Alloc-ID', values.active_alloc_id),
		kv('Active GEM-ID', values.active_gem_id),
		kv('OMCI VLAN', displayOmciVlanIds(values)),
		kv('组播下行 VLAN', displayMulticastVlanIds(values)),
		kv('IGMP 上行 Tag 动作', displayIgmpTagControl(values)),
		kv('IGMP 上行 VLAN', displayIgmpUpstreamVlanIds(values)),
		kv('OLT 广播密钥', displayBroadcastKeys(values)),
		kv('接收 OMCI 消息', values.rx_messages),
		kv('OMCI 解析错误', values.parse_errors)
	];
	return E('div', { class: 'pon-card' }, [
		E('div', { class: 'pon-card-title' }, [ 'OMCI 认证与业务', pill('info', item.section.line || '') ]),
		item.error ? E('div', { class: 'pon-error' }, item.error) : kvGrid(rows)
	]);
}

function renderOamCard(item) {
	var values = item.values || {};
	var rows = [
		kv('LLID OAM 通道在线', displayBoolean(values.channel_available)),
		kv('IEEE OAM 发现完成', displayBoolean(values.ieee_discovery_completed)),
		kv('OAM 配置', values.operator === 'ctc' ? 'IEEE 802.3ah + CTC' : 'IEEE 802.3ah')
	];
	if (values.operator === 'ctc') {
		rows.push(
			kv('CTC 发现', displayCtcDiscovery(values.ctc_discovery_state)),
			kv('CTC 版本', values.ctc_version == null ? '未协商' : '0x' + Number(values.ctc_version).toString(16)),
			kv('本地已配置 LOID', displayBoolean(values.loid_configured)),
			kv('LOID 认证', displayAuthentication(values.authentication_status)),
			kv('CTC VLAN 模式', displayVlanMode(values.vlan_mode)),
			kv('CTC VLAN', displayVlanIds(values))
		);
	}
	rows.push(
		kv('接收 OAM 消息', values.rx_messages),
		kv('OAM 解析错误', values.parse_errors)
	);
	return E('div', { class: 'pon-card' }, [
		E('div', { class: 'pon-card-title' }, [ 'EPON OAM 认证与业务', pill('info', item.section.line || '') ]),
		item.error ? E('div', { class: 'pon-error' }, item.error) : kvGrid(rows)
	]);
}

function lineTone(item) {
	if (item.error)
		return 'err';
	var reg = item.registration || {};
	var dp = item.datapath || {};
	var state = String(reg.onu_state || '');
	if (/^O5/.test(state) || dp.service_ready === true)
		return 'ok';
	if (/^O[2346]/.test(state))
		return 'warn';
	return 'err';
}

function renderLineSection(item, omciItems, oamItems, self) {
	var line = item.line || {};
	var frontend = item.frontend || {};
	var registration = item.registration || {};
	var counters = item.counters || {};
	var datapath = item.datapath || {};
	var mode = getLineModes(item);
	var epon = isEponMode(mode.shown);
	var tone = lineTone(item);
	var title = 'PON 线路 ' + (item.section.device || item.section['.name'] || '');
	var sub = modeLabel(mode.shown) + ' · ' + (item.section['.name'] || 'line0');

	if (item.error)
		return E('div', { class: 'pon-pro' }, [
			E('div', { class: 'pon-hero' }, [
				E('div', { class: 'pon-hero-main' }, [
					E('span', { class: 'pon-state-dot err' }),
					E('div', {}, [
						E('div', { class: 'pon-hero-title' }, title),
						E('div', { class: 'pon-hero-sub' }, sub)
					])
				])
			]),
			E('div', { class: 'pon-error' }, item.error)
		]);

	var mainRows;
	if (epon) {
		mainRows = [
			kv('当前线路模式', modeLabel(mode.active)),
			kv('配置线路模式', modeLabel(mode.configured)),
			kv('配置状态', !mode.active ? '线路已停止' : (mode.pending ? '重启接口后生效' : '已生效')),
			kv('线路状态', displayLifecycle(line.lifecycle)),
			kv('光信号检测', displayBoolean(line.optical_signal)),
			kv('PCS 同步', displayBoolean(line.pcs_sync)),
			kv('MPCP 状态', displayMpcpState(registration.mpcp_state)),
			kv('LLID0', registration.llid_valid === true ? registration.llid : '未分配'),
			kv('数据通道已配置', displayBoolean(datapath.data_path_configured)),
			kv('上行突发就绪', displayBoolean(registration.upstream_tx_armed)),
			kv('最近启动错误', line.last_start_error),
			kv('PCS Profile', line.pcs_profile_valid ? line.pcs_profile : '未配置')
		];
	} else {
		mainRows = [
			kv('当前线路模式', modeLabel(mode.active)),
			kv('配置线路模式', modeLabel(mode.configured)),
			kv('配置状态', !mode.active ? '线路已停止' : (mode.pending ? '重启接口后生效' : '已生效')),
			kv('线路状态', displayLifecycle(line.lifecycle)),
			kv('光信号检测', displayBoolean(line.optical_signal)),
			kv('PHY 就绪', displayBoolean(line.phy_ready)),
			kv((mode.shown === 'gpon' ? 'GTC' : 'XGTC') + ' 状态', displaySync(line.xgtc_sync)),
			kv('ONU 状态', displayOnuState(registration.onu_state)),
			kv('ONU-ID', registration.onu_id_valid === true ? registration.onu_id : '未分配'),
			kv('数据通道已配置', displayBoolean(datapath.data_path_configured)),
			kv('业务就绪', displayBoolean(datapath.service_ready)),
			kv('上行突发就绪', displayBoolean(registration.upstream_tx_armed)),
			kv('最近启动错误', line.last_start_error)
		];
	}

	var countersRows;
	if (epon) {
		countersRows = [
			tableRow('接收机启动次数', counters.rx_start_count),
			tableRow('PCS 同步丢失', counters.sync_losses),
			tableRow('PCS 恢复尝试', counters.recoveries),
			tableRow('PMA 完全重初始化', counters.full_reinitializations),
			tableRow('收到 Discovery Gate', counters.discovery_gates),
			tableRow('提交 Register Request', counters.register_requests),
			tableRow('收到 Register 消息', counters.register_messages),
			tableRow('发送 Register ACK', counters.register_acks),
			tableRow('Register NACK', counters.register_nacks),
			tableRow('MPCP 超时', counters.mpcp_timeouts),
			tableRow('MAC 错误', counters.mac_errors)
		];
	} else {
		countersRows = [
			tableRow('接收机启动次数', counters.rx_start_count),
			tableRow('线路同步丢失', counters.sync_losses),
			tableRow('接收机恢复尝试', counters.recoveries),
			tableRow('PMA 完全重初始化', counters.full_reinitializations),
			tableRow('下行传输帧', counters.xgtc_rx),
			tableRow('收到下行 PLOAMd', counters.ploamd_rx),
			tableRow('下行 GEM 帧', counters.xgem_rx),
			tableRow('发送上行突发', counters.upstream_bursts_tx),
			tableRow('发送上行 PLOAMu', counters.ploamu_tx),
			tableRow('上行 GEM 帧', counters.xgem_tx)
		];
	}
	countersRows.push(
		tableRow('校准状态', ({ ready: '已加载', missing: '缺失', invalid: '格式错误', 'not-required': '无需校准' })[frontend.calibration] || '未知'),
		tableRow('前端 TX Gate', frontend.error ? '读取失败' : displayBoolean(frontend.tx_gate_enabled))
	);

	var protocolCards = [];
	omciItems.forEach(function(it) {
		if (!isEponMode(mode.shown))
			protocolCards.push(renderOmciCard(it, mode));
	});
	oamItems.forEach(function(it) {
		if (epon)
			protocolCards.push(renderOamCard(it));
	});

	var nodes = [
		E('div', { class: 'pon-hero' }, [
			E('div', { class: 'pon-hero-main' }, [
				E('span', { class: 'pon-state-dot ' + tone }),
				E('div', {}, [
					E('div', { class: 'pon-hero-title' }, [
						title,
						' ',
						pill(tone, displayOnuState(registration.onu_state))
					]),
					E('div', { class: 'pon-hero-sub' }, sub + ' · ' + displayLifecycle(line.lifecycle))
				])
			]),
			E('div', { class: 'pon-actions' }, [
				E('button', {
					class: 'cbi-button cbi-button-action',
					click: ui.createHandlerFn(self, 'handleRefresh')
				}, '刷新状态'),
				E('button', {
					class: 'cbi-button cbi-button-negative',
					click: ui.createHandlerFn(self, 'handleRestart')
				}, '重启 PON 线路')
			])
		]),
		renderGauges(frontend),
		E('div', { class: 'pon-grid' }, [
			E('div', { class: 'pon-card' }, [
				E('div', { class: 'pon-card-title' }, [ '链路与注册', pill(tone, modeLabel(mode.shown)) ]),
				kvGrid(mainRows)
			])
		].concat(protocolCards)),
		renderDetailsTable(epon ? 'EPON 线路计数与诊断' : 'ITU-T PON 计数与诊断', countersRows, item.section['.name'])
	];
	return E('div', { class: 'pon-pro' }, nodes);
}

function renderStatus(data, self) {
	var nodes = [];
	var activeModes = {};
	data.lines.forEach(function(item) {
		var mode = getLineModes(item);
		activeModes[item.section['.name']] = mode.shown;
		nodes.push(renderLineSection(item, data.omci, data.oam, self));
	});
	if (!nodes.length)
		nodes.push(E('p', {}, '未配置 PON 实例。'));
	return nodes;
}

return view.extend({
	load: function() {
		return uci.load('pon').then(loadStatus);
	},

	render: function(data) {
		ensureCss();
		var self = this;
		var container = E('div', { id: 'pon-status' }, renderStatus(data, self));
		var root = E('div', { class: 'cbi-map' }, [
			E('h2', {}, 'PON 管理'),
			ponNav.render('status'),
			container
		]);

		poll.add(function() {
			return loadStatus().then(function(status) {
				var opened = Object.create(null);
				container.querySelectorAll('details[data-pon-details]').forEach(function(node) {
					if (node.open)
						opened[node.getAttribute('data-pon-details')] = true;
				});
				dom.content(container, renderStatus(status, self));
				container.querySelectorAll('details[data-pon-details]').forEach(function(node) {
					node.open = opened[node.getAttribute('data-pon-details')] === true;
				});
			});
		}, 5);
		return root;
	},

	handleRefresh: function() {
		var self = this;
		return loadStatus().then(function(status) {
			dom.content(document.getElementById('pon-status'), renderStatus(status, self));
			ui.addTimeLimitedNotification(null, E('p', {}, 'PON 状态已刷新'), 2500, 'notice');
		});
	},

	handleRestart: function() {
		var self = this;
		if (!window.confirm('PON 线路与 OMCI/OAM 接口将停止并重新启动，期间可能短暂断网。继续？'))
			return;
		return fs.exec_direct('/usr/libexec/airoha-pon-debug', [ 'restart' ]).then(function(output) {
			var result = JSON.parse(output);
			if (!result.ok)
				throw new Error('PON 重启失败');
			ui.addTimeLimitedNotification(null, E('p', {}, 'PON 线路已重启'), 3000, 'notice');
			return loadStatus().then(function(status) {
				dom.content(document.getElementById('pon-status'), renderStatus(status, self));
			});
		}).catch(function(error) {
			ui.addNotification(null, E('p', {}, '无法重启 PON：' + error.message));
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
