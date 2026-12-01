/*
 * 使用 Chrome DevTools Protocol 等待页面真正载入完成，然后截图。
 * 仅用于本地自动化测试：node test/capture_cdp.js <url> <out.png>
 */
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9444;
const PROFILE = path.join(__dirname, 'chrome-profile');
const url = process.argv[2] || 'http://127.0.0.1:8123/index.html';
const outPath = process.argv[3] || path.join(__dirname, 'out', 'cdp.png');

function sleep(ms) {
	return new Promise(function (resolve) {
		setTimeout(resolve, ms);
	});
}

async function waitForEndpoint(timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const response = await fetch('http://127.0.0.1:' + PORT + '/json/list');
			if (response.ok) {
				return await response.json();
			}
		} catch (err) {
			// 继续等待
		}
		await sleep(250);
	}
	throw new Error('Chrome 调试端口未就绪');
}

function connect(wsUrl) {
	return new Promise(function (resolve, reject) {
		const socket = new WebSocket(wsUrl);
		const pending = new Map();
		const events = [];
		let nextId = 1;
		socket.addEventListener('open', function () {
			resolve({
				socket: socket,
				events: events,
				send: function (method, params) {
					const id = nextId++;
					return new Promise(function (res, rej) {
						pending.set(id, { resolve: res, reject: rej, method: method });
						socket.send(JSON.stringify({ id: id, method: method, params: params || {} }));
					});
				},
			});
		});
		socket.addEventListener('error', function (event) {
			reject(new Error('WebSocket 错误：' + (event && event.message ? event.message : 'unknown')));
		});
		socket.addEventListener('message', function (event) {
			let message;
			try {
				message = JSON.parse(event.data);
			} catch (err) {
				return;
			}
			if (message.id && pending.has(message.id)) {
				const item = pending.get(message.id);
				pending.delete(message.id);
				if (message.error) {
					item.reject(new Error(item.method + '：' + message.error.message));
				} else {
					item.resolve(message.result);
				}
			} else if (message.method) {
				events.push(message);
			}
		});
	});
}

async function evaluate(client, expression, returnByValue) {
	const result = await client.send('Runtime.evaluate', {
		expression: expression,
		returnByValue: returnByValue !== false,
		awaitPromise: true,
	});
	if (result.exceptionDetails) {
		throw new Error('页面执行出错：' + (result.exceptionDetails.text || 'unknown'));
	}
	return result.result ? result.result.value : undefined;
}

async function main() {
	fs.mkdirSync(path.dirname(outPath), { recursive: true });
	if (!fs.existsSync(CHROME)) {
		throw new Error('找不到 Chrome：' + CHROME);
	}
	const args = [
		'--headless=new',
		'--no-sandbox',
		'--enable-unsafe-swiftshader',
		'--use-angle=swiftshader',
		'--hide-scrollbars',
		'--window-size=1600,1000',
		'--remote-debugging-port=' + PORT,
		'--user-data-dir=' + PROFILE,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-extensions',
		url,
	];
	const chrome = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
	let chromeStderr = '';
	chrome.stderr.on('data', function (data) {
		chromeStderr += data.toString();
	});

	let client = null;
	try {
		const targets = await waitForEndpoint(30000);
		const page = targets.find(function (target) {
			return target.type === 'page' && target.url.indexOf('chrome://') !== 0;
		});
		if (!page) {
			throw new Error('没有找到页面目标');
		}
		client = await connect(page.webSocketDebuggerUrl);
		await client.send('Runtime.enable');
		await client.send('Page.enable');
		await client.send('Emulation.setDeviceMetricsOverride', {
			width: 1600,
			height: 1000,
			deviceScaleFactor: 1,
			mobile: false,
		});

		const deadline = Date.now() + 90000;
		let info = null;
		while (Date.now() < deadline) {
			info = await evaluate(client, '(() => {' +
				'const loading = document.getElementById("loadingOverlay");' +
				'const canvas = document.querySelector("canvas");' +
				'const debug = window.__CSV_DEBUG__ || null;' +
				'return {' +
				'  ready: !!loading && loading.classList.contains("hidden"),' +
				'  top: (document.getElementById("topMapName") || {}).textContent,' +
				'  meta: (document.getElementById("topMapMeta") || {}).textContent,' +
				'  status: (document.getElementById("statusText") || {}).textContent,' +
				'  canvas: canvas ? { width: canvas.width, height: canvas.height } : null,' +
				'  debug: debug ? {' +
				'    frames: debug.frameCount, meshes: debug.meshes, calls: debug.renderCalls,' +
				'    tris: debug.renderTriangles, sceneChildren: debug.sceneChildren,' +
				'    position: debug.cameraPosition, direction: debug.cameraDirection,' +
				'    stats: debug.stats' +
				'  } : null,' +
				'  toasts: Array.from(document.querySelectorAll(".toast")).map(function (item) { return item.textContent; })' +
				'};' +
				'})()');
			const loaded = info && info.ready && info.top && info.top !== '未载入地图' &&
				(!info.debug || (info.debug.meshes > 0 && info.debug.calls > 0));
			if (loaded) {
				break;
			}
			await sleep(400);
		}
		if (info && info.debug) {
			await evaluate(client, 'window.__CSV_DEBUG__.render && window.__CSV_DEBUG__.render()');
			await sleep(300);
		}
		const action = process.argv[4];
		if (action) {
			await evaluate(client, action);
			await sleep(400);
			await evaluate(client, 'window.__CSV_DEBUG__ && window.__CSV_DEBUG__.render && window.__CSV_DEBUG__.render()');
			await sleep(250);
			info = await evaluate(client, '(() => {' +
				'const debug = window.__CSV_DEBUG__ || null;' +
				'return { status: (document.getElementById("statusText") || {}).textContent,' +
				'  debug: debug ? { frames: debug.frameCount, meshes: debug.meshes, calls: debug.renderCalls,' +
				'    tris: debug.renderTriangles, position: debug.cameraPosition, direction: debug.cameraDirection } : null,' +
				'  toasts: Array.from(document.querySelectorAll(".toast")).map(function (item) { return item.textContent; }) };' +
				'})()');
		}
		const shot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
		fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
		console.log('截图已保存：' + outPath);
		console.log(JSON.stringify(info, null, 2));
		const errors = client.events.filter(function (event) {
			return event.method === 'Runtime.exceptionThrown' ||
				(event.method === 'Runtime.consoleAPICalled' && event.params && event.params.type === 'error');
		});
		if (errors.length) {
			console.log('页面错误：');
			for (let i = 0; i < errors.length; i++) {
				console.log(JSON.stringify(errors[i].params).substring(0, 1200));
			}
		} else {
			console.log('页面无 console 错误。');
		}
	} catch (err) {
		console.error(err);
		if (chromeStderr) {
			console.error(chromeStderr.split('\n').slice(-20).join('\n'));
		}
		process.exitCode = 1;
	} finally {
		if (client) {
			try {
				client.socket.close();
			} catch (err) {
				// 忽略
			}
		}
		spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
	}
}

main();
