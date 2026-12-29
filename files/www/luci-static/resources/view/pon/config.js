// SPDX-License-Identifier: Apache-2.0
// ZWRT 风格 PON 接口配置页（基于 PonWRT luci-app-pon，仅前端布局与样式调整）

'use strict';
'require dom';
'require form';
'require fs';
'require rpc';
'require uci';
'require ui';
'require view';
'require view.pon.nav as ponNav';

var CSS_ID = 'pon-pro-stylesheet';
var callSystemBoard = rpc.declare({ object: 'system', method: 'board' });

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
	default: return mode || '驱动默认';
	}
}

function onuStateLabel(state) {
	switch (state) {
	case 'O1': return 'O1 — 初始';
	case 'O2_3': return 'O2-3 — 序列号';
	case 'O4': return 'O4 — 测距';
	case 'O5': return 'O5 — 运行';
	case 'O7': return 'O7 — 紧急停止';
	default: return state || '状态未知';
	}
}

function stateTone(snapshot) {
	var reg = (snapshot && snapshot.registration) || {};
	var dp = (snapshot && snapshot.datapath) || {};
	var s = String(reg.onu_state || '');
	if (/^O5/.test(s) || dp.service_ready === true)
		return 'ok';
	if (/^O[2346]/.test(s))
		return 'warn';
	return snapshot ? 'err' : 'muted';
}

function pill(tone, text) {
	return E('span', { class: 'pon-pill ' + tone }, text);
}

/* Printable ASCII keeps JavaScript character counts equal to wire byte counts. */
function validatePrintableAscii(value, minimum, maximum) {
	if (value == null || value === '')
		return true;

	if (!/^[\x20-\x7e]+$/.test(value))
		return '仅允许可打印 ASCII 字符。';

	if (value.length < minimum || value.length > maximum) {
		if (minimum === maximum)
			return '长度必须为 ' + maximum + ' 字节。';

		return '长度必须在 ' + minimum + ' 到 ' + maximum + ' 字节之间。';
	}

	return true;
}

function asciiLength(minimum, maximum) {
	return function(sectionId, value) {
		return validatePrintableAscii(value, minimum, maximum);
	};
}

function validateSerialNumber(sectionId, value) {
	if (value == null || value === '')
		return true;

	if (/^[0-9a-fA-F]{16}$/.test(value) ||
	    /^[A-Za-z0-9]{4}[0-9a-fA-F]{8}$/.test(value))
		return true;

	return '请使用 16 位十六进制，或 4 位厂商字符加 8 位十六进制。';
}

function validateChipsetId(sectionId, value) {
	if (value == null || value === '' || /^[0-9a-fA-F]{16}$/.test(value))
		return true;

	return '请使用 16 位十六进制。';
}

function sectionUsesEpon(sectionId) {
	var line = uci.get('pon', sectionId, 'line');

	return isEponMode(uci.get('pon', line, 'mode'));
}

function formatStorageSize(bytes) {
	var units = [ 'B', 'KiB', 'MiB', 'GiB' ];
	var size = Number(bytes);
	var unit = 0;

	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit++;
	}

	return '%s %s'.format(size >= 10 || unit === 0 ? size.toFixed(0) : size.toFixed(1), units[unit]);
}

function parseStorageList(output) {
	var targets = JSON.parse(output);
	return Object.keys(targets).map(function(name) {
		var target = targets[name];
		return {
			id: name,
			label: '%s · %s · %s'.format(
				name, target.type.toUpperCase(), formatStorageSize(target.size))
		};
	});
}

function loadSnapshot() {
	var lines = uci.sections('pon', 'xpon') || [];
	var section = lines[0] || {};
	var device = section.device || 'pon0';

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

function identityInfo(board, snapshot) {
	var xpon = (uci.sections('pon', 'xpon') || [])[0] || {};
	var omci = (uci.sections('pon', 'omci') || [])[0] || null;
	var oam = (uci.sections('pon', 'oam') || [])[0] || null;
	var line = (snapshot && snapshot.line) || {};
	var activeMode = (line.active_mode && line.active_mode !== 'none') ? line.active_mode : (xpon.mode || '');

	return {
		model: (board && board.model) || '-',
		version: (board && board.release && board.release.description) || '-',
		device: xpon.device || 'pon0',
		mode: modeLabel(activeMode),
		sn: xpon.serial_number || '板级默认',
		loid: (omci && omci.loid) || (oam && oam.loid) || '未配置'
	};
}

return view.extend({
	load: function() {
		var storages = L.resolveDefault(
			fs.exec('/usr/libexec/airoha-pon-data', [ 'list' ]), null
		).then(function(result) {
			if (!result || result.code != 0)
				return [];
			try {
				return parseStorageList(result.stdout);
			} catch (e) {
				return [];
			}
		});

		return Promise.all([
			storages,
			L.resolveDefault(callSystemBoard(), {}),
			uci.load('pon')
		]).then(function(res) {
			return loadSnapshot().then(function(snapshot) {
				return { storages: res[0], board: res[1] || {}, snapshot: snapshot };
			});
		});
	},

	handleBoardDataUpload: function(storages, selector) {
		var storage = storages[Number(selector.value)];

		return ui.uploadFile('/tmp/pon-board-data.bin').then(function() {
			return fs.exec('/usr/libexec/airoha-pon-data', [ 'write', storage.id ]).then(function(result) {
				if (result.code != 0)
					throw new Error(result.stderr || result.stdout || '写入失败。');

				var message = [
					'板级数据已写入 %s 并校验通过，重启设备后生效。'.format(storage.label)
				];
				if (result.stdout.trim())
					message.push(E('br'), result.stdout.trim());
				ui.addNotification(null, E('p', message));
			}).catch(function(error) {
				ui.addNotification(null, E('p', [
					'写入板级数据失败：%s'.format(error.message)
				]));
			});
		});
	},

	handleRefresh: function() {
		var self = this;

		return uci.load('pon').then(function() {
			return Promise.all([
				loadSnapshot(),
				L.resolveDefault(callSystemBoard(), {})
			]);
		}).then(function(res) {
			var snapshot = res[0], board = res[1] || {};
			var info = identityInfo(board, snapshot);
			var tiles = self._tiles || {};
			var keys = [ 'model', 'version', 'device', 'mode', 'sn', 'loid' ];

			keys.forEach(function(key) {
				if (tiles[key])
					tiles[key].textContent = info[key];
			});

			if (self._dot)
				self._dot.className = 'pon-state-dot ' + stateTone(snapshot);
			if (self._pill) {
				var reg = (snapshot && snapshot.registration) || {};
				self._pill.className = 'pon-pill ' + stateTone(snapshot);
				self._pill.textContent = onuStateLabel(reg.onu_state);
			}

			ui.addTimeLimitedNotification(null, E('p', {}, 'PON 状态已刷新'), 2500, 'notice');
		});
	},

	render: function(data) {
		var self = this;
		var storages = (data && data.storages) || [];
		var snapshot = (data && data.snapshot) || null;
		var info = identityInfo((data && data.board) || {}, snapshot);
		var reg = (snapshot && snapshot.registration) || {};
		var tone = stateTone(snapshot);
		var m, s, o, selector;

		ensureCss();

		m = new form.Map('pon', null, null);
		m.readonly = !L.hasViewPermission();

		s = m.section(form.TypedSection, 'xpon', '链路与硬件');
		s.anonymous = true;
		s.addremove = false;
		s.description = '线路模式与注册身份在 PON 接口重启后生效。';

		o = s.option(form.DummyValue, 'device', 'PON 接口');
		o.default = '-';

		o = s.option(form.ListValue, 'mode', '线路模式');
		o.default = '';
		o.value('', '驱动默认');
		o.value('xgpon', 'XG-PON');
		o.value('xgspon', 'XGS-PON');
		o.value('epon-10g-1g', '10G-EPON 10G/1G');
		o.value('epon-10g-10g', '10G-EPON 10G/10G');

		o = s.option(form.Value, 'serial_number', '序列号 (SN)');
		o.placeholder = '板级默认序列号';
		o.rmempty = true;
		o.validate = validateSerialNumber;
		o.depends('mode', '');
		o.depends('mode', 'xgpon');
		o.depends('mode', 'xgspon');

		o = s.option(form.Value, 'registration_id', 'Registration-ID');
		o.password = true;
		o.rmempty = true;
		o.depends('mode', '');
		o.depends('mode', 'xgpon');
		o.depends('mode', 'xgspon');
		o.validate = asciiLength(1, 36);
		o.description = '可选；留空时发送全 0。';

		s = m.section(form.TypedSection, 'omci', 'OMCI 认证与身份');
		s.anonymous = true;
		s.addremove = false;
		s.filter = function(sectionId) {
			return !sectionUsesEpon(sectionId);
		};
		s.tab('authentication', 'OLT 认证');
		s.tab('identity', 'ONU 身份');
		s.tab('compatibility', '兼容性');

		o = s.taboption('authentication', form.DummyValue, 'line', 'XG-PON 配置');
		o.default = '-';

		o = s.taboption('authentication', form.DummyValue, 'device', 'OMCI 接口');
		o.default = '-';

		o = s.taboption('authentication', form.Value, 'loid', 'LOID');
		o.rmempty = true;
		o.validate = asciiLength(1, 24);

		o = s.taboption('authentication', form.Value, 'loid_password', 'LOID 密码');
		o.password = true;
		o.rmempty = true;
		o.validate = asciiLength(1, 12);

		o = s.taboption('identity', form.Value, 'vendor_id', '厂商 ID');
		o.rmempty = true;
		o.validate = asciiLength(4, 4);
		o.description = '通常与序列号前 4 个字符相同。';

		o = s.taboption('identity', form.Value, 'equipment_id', '设备型号 (Equipment ID)');
		o.rmempty = true;
		o.validate = asciiLength(1, 20);

		o = s.taboption('identity', form.Value, 'hardware_version', '硬件版本');
		o.rmempty = true;
		o.validate = asciiLength(1, 14);

		o = s.taboption('identity', form.Value, 'software_version', '软件版本');
		o.rmempty = true;
		o.validate = asciiLength(1, 14);

		o = s.taboption('identity', form.Value, 'operator_id', '运营商 ID');
		o.rmempty = true;
		o.validate = asciiLength(1, 4);

		o = s.taboption('compatibility', form.ListValue, 'omcc_version', 'OMCC 版本');
		o.value('0xb0', '0xb0');
		o.value('0x86', '0x86');
		o.default = '0xb0';
		o.rmempty = false;
		o.description = '如果 ONU 无法在华为 OLT 上注册，可尝试 OMCC 版本 0x86。';

		o = s.taboption('compatibility', form.Flag, 'alcl_hgu', 'ALCL HGU 端口布局');
		o.default = '0';
		o.rmempty = true;

		o = s.taboption('compatibility', form.Flag, 'disable_enhanced_security', '禁用增强安全 (Class 332)');
		o.default = '0';
		o.rmempty = true;

		o = s.taboption('compatibility', form.Value, 'alloc_id_timeout', 'Alloc-ID 等待超时');
		o.datatype = 'uinteger';
		o.placeholder = '30';
		o.rmempty = true;
		o.description = '数据路径等待 PLOAM 分配 Alloc-ID 的秒数，超时后上报失败；ONU 之后仍会继续等待，0 表示禁用超时。';

		s = m.section(form.TypedSection, 'oam', 'EPON OAM 认证与身份');
		s.anonymous = true;
		s.addremove = false;
		s.filter = function(sectionId) {
			return sectionUsesEpon(sectionId);
		};
		s.tab('authentication', 'OLT 认证');
		s.tab('identity', 'ONU 身份');

		o = s.taboption('authentication', form.DummyValue, 'line', 'EPON 配置');
		o.default = '-';

		o = s.taboption('authentication', form.DummyValue, 'device', 'OAM 接口');
		o.default = '-';

		o = s.taboption('authentication', form.ListValue, 'operator', 'OAM 配置模式');
		o.default = 'ctc';
		o.value('ieee', 'IEEE 802.3ah');
		o.value('ctc', 'IEEE 802.3ah + CTC');

		o = s.taboption('authentication', form.Value, 'loid', 'LOID');
		o.rmempty = true;
		o.depends('operator', 'ctc');
		o.validate = asciiLength(1, 24);

		o = s.taboption('authentication', form.Value, 'loid_password', 'LOID 密码');
		o.password = true;
		o.rmempty = true;
		o.depends('operator', 'ctc');
		o.validate = asciiLength(1, 12);

		o = s.taboption('identity', form.Value, 'vendor_id', '厂商 ID');
		o.rmempty = true;
		o.validate = asciiLength(4, 4);

		o = s.taboption('identity', form.Value, 'model', 'ONU 短型号');
		o.rmempty = true;
		o.validate = asciiLength(4, 4);

		o = s.taboption('identity', form.Value, 'equipment_id', '设备型号 (Equipment ID)');
		o.rmempty = true;
		o.validate = asciiLength(1, 16);

		o = s.taboption('identity', form.Value, 'hardware_version', '硬件版本');
		o.rmempty = true;
		o.validate = asciiLength(1, 8);

		o = s.taboption('identity', form.Value, 'software_version', '软件版本');
		o.rmempty = true;
		o.validate = asciiLength(1, 16);

		o = s.taboption('identity', form.Value, 'firmware_version', '固件版本');
		o.rmempty = true;
		o.validate = asciiLength(1, 127);

		o = s.taboption('identity', form.Value, 'chipset_id', '芯片 ID');
		o.rmempty = true;
		o.validate = validateChipsetId;

		o = s.taboption('identity', form.Value, 'ge_ports', '以太网端口数量');
		o.default = '1';
		o.datatype = 'range(1,64)';

		return m.render().then(function(mapNode) {
			self._tiles = {};

			var pillEl = pill(tone, onuStateLabel(reg.onu_state));
			var dotEl = E('span', { class: 'pon-state-dot ' + tone });
			self._pill = pillEl;
			self._dot = dotEl;

			var hero = E('div', { class: 'pon-hero' }, [
				E('div', { class: 'pon-hero-main' }, [
					dotEl,
					E('div', {}, [
						E('div', { class: 'pon-hero-title' }, [ 'PON 接口配置', ' ', pillEl ]),
						E('div', { class: 'pon-hero-sub' },
							'线路模式、OLT 认证与 ONU 身份；修改后需保存并应用，模式与注册身份在 PON 接口重启后生效')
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
				[ 'model', '设备型号', info.model ],
				[ 'version', '固件版本', info.version ],
				[ 'device', 'PON 接口', info.device ],
				[ 'mode', '当前线路模式', info.mode ],
				[ 'sn', '序列号 (SN)', info.sn ],
				[ 'loid', 'LOID / 注册 ID', info.loid ]
			];
			var tiles = E('div', { class: 'pon-tiles' }, tileDefs.map(function(def) {
				var value = E('div', { class: 'v' }, def[2]);
				self._tiles[def[0]] = value;
				return E('div', { class: 'pon-tile' }, [
					E('div', { class: 'k' }, def[1]),
					value
				]);
			}));

			var nodes = [ ponNav.render('config'), hero, tiles, mapNode ];

			if (storages.length) {
				selector = E('select', { class: 'cbi-input-select' },
					storages.map(function(storage, index) {
						return E('option', { value: String(index) }, storage.label);
					}));

				nodes.push(E('div', { class: 'pon-card pon-board-data' }, [
					E('div', { class: 'pon-card-title' }, 'PON 板级数据'),
					E('div', { class: 'pon-board-row' }, [
						E('label', { class: 'pon-board-label' }, '目标存储'),
						E('div', { class: 'pon-board-field' }, [
							selector,
							E('button', {
								class: 'cbi-button cbi-button-action',
								disabled: m.readonly || null,
								click: ui.createHandlerFn(self, 'handleBoardDataUpload', storages, selector)
							}, '上传并写入')
						])
					])
				]));
			}

			return E('div', { class: 'pon-pro pon-config' }, nodes);
		});
	}
});
