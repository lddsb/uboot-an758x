// SPDX-License-Identifier: Apache-2.0
// ZWRT 风格 IPTV 配置页（并入 PON 插件，基于 PonWRT luci-app-iptv，仅前端布局与样式调整）

'use strict';
'require form';
'require fs';
'require network';
'require uci';
'require ui';
'require view';
'require view.pon.nav as ponNav';

function validateIfname(sectionId, value) {
	if (!/^[A-Za-z0-9_.:-]{1,15}$/.test(value || ''))
		return '请输入不超过 15 个字符的 Linux 网络设备名称。';

	return true;
}

function onuStateLabel(state) {
	switch (state) {
	case 'O1': return 'O1 — 初始';
	case 'O2_3': return 'O2-3 — 序列号';
	case 'O4': return 'O4 — 测距';
	case 'O5': return 'O5 — 运行';
	case 'O7': return 'O7 — 紧急停止';
	default: return state || '未知';
	}
}

function loadPonState() {
	var lines = uci.sections('pon', 'xpon') || [];
	var device = (lines[0] && lines[0].device) || 'pon0';

	return L.resolveDefault(fs.exec('/usr/sbin/ponctl',
		[ '--device', device, 'status', '--json' ]), null).then(function(result) {
		if (!result || result.code != 0)
			return null;
		try {
			return JSON.parse(result.stdout);
		} catch (e) {
			return null;
		}
	});
}

function deviceMap(devices) {
	var byName = {};

	(devices || []).forEach(function(dev) {
		if (dev && typeof dev.getName === 'function')
			byName[dev.getName()] = dev;
	});

	return byName;
}

function deviceUp(dev) {
	if (!dev || typeof dev.isUp !== 'function')
		return false;
	try {
		return dev.isUp() === true;
	} catch (e) {
		return false;
	}
}

/* 与 /usr/libexec/iptv-apply 中 resolve_igmp_port() 保持一致 */
function resolveIgmpPort(cfg) {
	if (!cfg.igmp_vlan)
		return cfg.multicast_vlan ? 'ct-iptv-mc' : 'ct-iptv-svc';
	if (cfg.igmp_vlan === cfg.service_vlan)
		return 'ct-iptv-svc';
	if (cfg.multicast_vlan && cfg.igmp_vlan === cfg.multicast_vlan)
		return 'ct-iptv-mc';
	return 'ct-iptv-igmp';
}

function readConfig() {
	return {
		enabled: uci.get('iptv', 'config', 'enabled') === '1',
		lan_port: uci.get('iptv', 'config', 'lan_port') || '',
		uplink: uci.get('iptv', 'config', 'uplink') || 'pon0',
		service_vlan: uci.get('iptv', 'config', 'service_vlan') || '',
		multicast_vlan: uci.get('iptv', 'config', 'multicast_vlan') || '',
		igmp_vlan: uci.get('iptv', 'config', 'igmp_vlan') || ''
	};
}

function runtimeInfo(devices, cfg) {
	var byName = deviceMap(devices);
	var bridge = byName['br-iptv'] || null;
	var svc = byName['ct-iptv-svc'] || null;
	var mc = byName['ct-iptv-mc'] || null;
	var igmpPort = resolveIgmpPort(cfg);
	var igmp = byName[igmpPort] || null;
	var lan = cfg.lan_port ? (byName[cfg.lan_port] || null) : null;

	return {
		active: !!bridge,
		bridge: bridge,
		svc: svc,
		mc: mc,
		igmp: igmp,
		igmpPort: igmpPort,
		lan: lan
	};
}

function deviceStatusText(dev, configured) {
	if (!configured)
		return '未配置';
	if (!dev)
		return '未建立';
	return deviceUp(dev) ? '运行中' : '已建立，未运行';
}

function toneOf(cfg, runtime, ponState) {
	if (!cfg.enabled)
		return 'muted';
	if (!runtime.active)
		return 'warn';
	var onu = String((ponState && ponState.registration && ponState.registration.onu_state) || '');
	if (onu && !/^O5/.test(onu))
		return 'warn';
	return 'ok';
}

function statePillText(cfg, runtime) {
	if (!cfg.enabled)
		return '未启用';
	return runtime.active ? '运行中' : '待应用';
}

function pill(tone, text) {
	return E('span', { class: 'pon-pill ' + tone }, text);
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('iptv'),
			uci.load('pon'),
			L.resolveDefault(network.getDevices(), [])
		]).then(function(res) {
			return loadPonState().then(function(snapshot) {
				return { devices: res[2] || [], snapshot: snapshot };
			});
		});
	},

	updateStatus: function(devices, snapshot) {
		var cfg = readConfig();
		var runtime = runtimeInfo(devices, cfg);
		var tone = toneOf(cfg, runtime, snapshot);
		var refs = this._refs || {};
		var onu = (snapshot && snapshot.registration && snapshot.registration.onu_state) || '';

		if (refs.dot)
			refs.dot.className = 'pon-state-dot ' + tone;
		if (refs.pill) {
			refs.pill.className = 'pon-pill ' + tone;
			refs.pill.textContent = statePillText(cfg, runtime);
		}
		if (refs.tiles) {
			refs.tiles.lan.textContent = cfg.lan_port || '未选择';
			refs.tiles.uplink.textContent = cfg.uplink;
			refs.tiles.service.textContent = cfg.service_vlan || '-';
			refs.tiles.multicast.textContent = cfg.multicast_vlan || (cfg.service_vlan ? '与业务 VLAN 相同' : '-');
			refs.tiles.igmp.textContent = cfg.igmp_vlan || (cfg.multicast_vlan ? '跟随组播 VLAN' : '跟随业务 VLAN');
			refs.tiles.runtime.textContent = !cfg.enabled ? '未启用' : (runtime.active ? '已生效' : '待应用');
			refs.tiles.pon.textContent = onuStateLabel(onu);
		}
		if (refs.bridgePill) {
			refs.bridgePill.className = 'pon-pill ' + (runtime.active ? 'ok' : (cfg.enabled ? 'warn' : 'muted'));
			refs.bridgePill.textContent = runtime.active ? 'br-iptv' : '未建立';
		}
		if (refs.runtime) {
			refs.runtime.bridge.textContent = runtime.active ? (deviceUp(runtime.bridge) ? '运行中' : '已建立，未运行') : '未建立';
			refs.runtime.svc.textContent = deviceStatusText(runtime.svc, cfg.enabled);
			refs.runtime.mc.textContent = deviceStatusText(runtime.mc, cfg.enabled && !!cfg.multicast_vlan);
			refs.runtime.igmp.textContent = cfg.enabled
				? runtime.igmpPort + ' · ' + deviceStatusText(runtime.igmp, true)
				: '未配置';
			refs.runtime.lan.textContent = cfg.lan_port
				? cfg.lan_port + ' · ' + (runtime.lan ? (deviceUp(runtime.lan) ? '在线' : '离线') : '未找到')
				: '未选择';
		}
	},

	handleRefresh: function() {
		var self = this;

		uci.unload('iptv');
		uci.unload('pon');

		return Promise.all([
			uci.load('iptv'),
			uci.load('pon'),
			L.resolveDefault(network.flushCache().then(function() {
				return network.getDevices();
			}), [])
		]).then(function(res) {
			return loadPonState().then(function(snapshot) {
				self.updateStatus(res[2] || [], snapshot);
				ui.addTimeLimitedNotification(null, E('p', {}, 'IPTV 状态已刷新'), 2500, 'notice');
			});
		});
	},

	render: function(data) {
		var self = this;
		var devices = (data && data.devices) || [];
		var snapshot = (data && data.snapshot) || null;
		var cfg = readConfig();
		var runtime = runtimeInfo(devices, cfg);
		var tone = toneOf(cfg, runtime, snapshot);
		var onu = (snapshot && snapshot.registration && snapshot.registration.onu_state) || '';
		var m, s, o, currentPort, lanPorts;

		ponNav.ensureCss();
		self._refs = { tiles: {}, runtime: {} };

		var dotEl = E('span', { class: 'pon-state-dot ' + tone });
		var pillEl = pill(tone, statePillText(cfg, runtime));
		self._refs.dot = dotEl;
		self._refs.pill = pillEl;

		var hero = E('div', { class: 'pon-hero' }, [
			E('div', { class: 'pon-hero-main' }, [
				dotEl,
				E('div', {}, [
					E('div', { class: 'pon-hero-title' }, [ 'IPTV 配置', ' ', pillEl ]),
					E('div', { class: 'pon-hero-sub' },
						'将指定 LAN 口划为机顶盒专用口，按运营商 VLAN 建立 IPTV 桥接；与 PON 线路、OMCI 认证在同一入口管理')
				])
			]),
			E('div', { class: 'pon-actions' }, [
				E('button', {
					class: 'cbi-button cbi-button-action',
					click: ui.createHandlerFn(self, 'handleRefresh')
				}, '刷新状态')
			])
		]);

		var tileDefs = [
			[ 'lan', '机顶盒 LAN 口', cfg.lan_port || '未选择' ],
			[ 'uplink', '上行设备', cfg.uplink ],
			[ 'service', '业务 VLAN', cfg.service_vlan || '-' ],
			[ 'multicast', '组播 VLAN', cfg.multicast_vlan || (cfg.service_vlan ? '与业务 VLAN 相同' : '-') ],
			[ 'igmp', 'IGMP 上行 VLAN', cfg.igmp_vlan || (cfg.multicast_vlan ? '跟随组播 VLAN' : '跟随业务 VLAN') ],
			[ 'runtime', '运行状态', !cfg.enabled ? '未启用' : (runtime.active ? '已生效' : '待应用') ],
			[ 'pon', 'PON 状态', onuStateLabel(onu) ]
		];

		var tiles = E('div', { class: 'pon-tiles' }, tileDefs.map(function(def) {
			var value = E('div', { class: 'v' }, def[2]);
			self._refs.tiles[def[0]] = value;
			return E('div', { class: 'pon-tile' }, [
				E('div', { class: 'k' }, def[1]),
				value
			]);
		}));

		function runtimeRow(key, label, text) {
			var value = E('span', { class: 'v' }, text);
			self._refs.runtime[key] = value;
			return E('div', { class: 'pon-kv' }, [
				E('span', { class: 'k' }, label),
				value
			]);
		}

		var bridgePill = pill(runtime.active ? 'ok' : (cfg.enabled ? 'warn' : 'muted'), runtime.active ? 'br-iptv' : '未建立');
		self._refs.bridgePill = bridgePill;

		var runtimeCard = E('div', { class: 'pon-card' }, [
			E('div', { class: 'pon-card-title' }, [
				'IPTV 运行状态',
				bridgePill
			]),
			E('div', { class: 'pon-kv-grid' }, [
				runtimeRow('bridge', 'IPTV 桥接 (br-iptv)',
					runtime.active ? (deviceUp(runtime.bridge) ? '运行中' : '已建立，未运行') : '未建立'),
				runtimeRow('svc', '业务 VLAN 设备 (ct-iptv-svc)',
					deviceStatusText(runtime.svc, cfg.enabled)),
				runtimeRow('mc', '组播 VLAN 设备 (ct-iptv-mc)',
					deviceStatusText(runtime.mc, cfg.enabled && !!cfg.multicast_vlan)),
				runtimeRow('igmp', 'IGMP 上行设备',
					cfg.enabled ? runtime.igmpPort + ' · ' + deviceStatusText(runtime.igmp, true) : '未配置'),
				runtimeRow('lan', '机顶盒端口',
					cfg.lan_port
						? cfg.lan_port + ' · ' + (runtime.lan ? (deviceUp(runtime.lan) ? '在线' : '离线') : '未找到')
						: '未选择')
			])
		]);

		m = new form.Map('iptv', null, null);
		m.readonly = !L.hasViewPermission();

		s = m.section(form.NamedSection, 'config', 'iptv', 'IPTV 桥接配置',
			'保存并应用后会自动重建 IPTV 桥接、重载防火墙与网络；所选 LAN 口会从 br-lan 移出并专用于机顶盒。');
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', '启用 IPTV 桥接');
		o.default = '0';
		o.rmempty = false;

		currentPort = uci.get('iptv', 'config', 'lan_port');
		lanPorts = devices.map(function(device) {
			return device.getName();
		}).filter(function(name) {
			return /^lan[0-9]+$/.test(name);
		}).sort();

		o = s.option(form.ListValue, 'lan_port', '机顶盒 LAN 口',
			'所选端口将专用于机顶盒。');
		o.rmempty = false;
		lanPorts.forEach(function(name) {
			o.value(name);
		});
		if (currentPort && lanPorts.indexOf(currentPort) < 0)
			o.value(currentPort);
		o.depends('enabled', '1');

		o = s.option(form.Value, 'uplink', '上行设备',
			'承载运营商 VLAN 的网络设备，通常为 pon0。');
		o.default = 'pon0';
		o.rmempty = false;
		o.validate = validateIfname;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'service_vlan', '业务 VLAN',
			'承载 DHCP、鉴权和点播；未设置独立组播 VLAN 时也承载组播流量。');
		o.placeholder = '43';
		o.datatype = 'range(1,4094)';
		o.rmempty = false;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'multicast_vlan', '组播 VLAN',
			'可选。使用独立组播 VLAN 时，IPv4 组播向机顶盒下行，并允许 IGMP 上行。');
		o.placeholder = '40';
		o.datatype = 'range(1,4094)';
		o.rmempty = true;
		o.depends('enabled', '1');
		o.validate = function(sectionId, value) {
			var serviceVlan = this.section.formvalue(sectionId, 'service_vlan');

			if (value && value === serviceVlan)
				return '两种业务共用同一 VLAN 时，请将组播 VLAN 留空。';

			return true;
		};

		o = s.option(form.Value, 'igmp_vlan', 'IGMP 上行 VLAN',
			'可选。留空时使用组播 VLAN；未设置独立组播 VLAN 时使用业务 VLAN。');
		o.placeholder = '与组播流量相同';
		o.datatype = 'range(1,4094)';
		o.rmempty = true;
		o.depends('enabled', '1');

		return m.render().then(function(mapNode) {
			return E([], [
				ponNav.render('iptv'),
				E('div', { class: 'pon-pro pon-config' }, [
					hero,
					tiles,
					runtimeCard,
					mapNode
				])
			]);
		});
	}
});
