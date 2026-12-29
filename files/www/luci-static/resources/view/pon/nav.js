// SPDX-License-Identifier: Apache-2.0
// PON 插件标签栏：将基本配置、状态信息、硬件信息、诊断与 IPTV 配置收拢在同一个 PON 入口下（ZWRT 风格）

'use strict';
'require baseclass';

var CSS_ID = 'pon-pro-stylesheet';

var TABS = [
	{ id: 'config', label: '基本配置', node: 'admin/network/pon/config' },
	{ id: 'status', label: '状态信息', node: 'admin/network/pon/status' },
	{ id: 'hardware', label: '硬件信息', node: 'admin/network/pon/hardware' },
	{ id: 'diagnostics', label: '诊断', node: 'admin/network/pon/diagnostics' },
	{ id: 'iptv', label: 'IPTV 配置', node: 'admin/network/pon/iptv' }
];

function ensureCss() {
	if (document.getElementById(CSS_ID))
		return;
	var link = document.createElement('link');
	link.id = CSS_ID;
	link.rel = 'stylesheet';
	link.href = L.resource('view/pon/pon-pro.css') + '?v=4';
	document.head.appendChild(link);
}

return baseclass.extend({
	ensureCss: ensureCss,

	render: function(active) {
		ensureCss();

		return E('div', { class: 'pon-tabs', role: 'tablist' }, TABS.map(function(tab) {
			var current = tab.id === active;

			return E('a', {
				class: current ? 'active' : '',
				href: L.url(tab.node),
				role: 'tab',
				'aria-selected': current ? 'true' : 'false'
			}, tab.label);
		}));
	}
});
