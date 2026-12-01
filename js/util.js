/*
 * 通用工具：字节读取、实体字符串解析、文件读取、坐标转换等。
 */
(function (global) {
	'use strict';

	// Clamp 将数值限制在区间内
	function clamp(value, min, max) {
		if (value < min) {
			return min;
		}
		if (value > max) {
			return max;
		}
		return value;
	}

	// nextFrame 等待下一帧，让浏览器有机会刷新界面
	function nextFrame() {
		if (typeof requestAnimationFrame === 'function') {
			return new Promise(function (resolve) {
				requestAnimationFrame(function () {
					resolve();
				});
			});
		}
		return new Promise(function (resolve) {
			setTimeout(resolve, 0);
		});
	}

	// sleep 等待指定的毫秒数
	function sleep(ms) {
		return new Promise(function (resolve) {
			setTimeout(resolve, ms);
		});
	}

	// decodeText 尝试 UTF-8，失败后尝试 GBK，最后退回 Latin-1
	function decodeText(bytes) {
		let end = bytes.length;
		for (let i = 0; i < bytes.length; i++) {
			if (bytes[i] === 0) {
				end = i;
				break;
			}
		}
		const slice = bytes.subarray(0, end);
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(slice);
		} catch (err) {
			// 忽略，继续尝试 GBK
		}
		try {
			return new TextDecoder('gbk').decode(slice);
		} catch (err) {
			// 忽略，继续尝试 Latin-1
		}
		let out = '';
		for (let i = 0; i < slice.length; i++) {
			out += String.fromCharCode(slice[i]);
		}
		return out;
	}

	// readQuoted 从 pos 处的引号开始读取一个字符串
	function readQuoted(text, pos) {
		let out = '';
		let i = pos + 1;
		while (i < text.length) {
			const ch = text[i];
			if (ch === '"') {
				return { value: out, next: i + 1 };
			}
			if (ch === '\\' && i + 1 < text.length) {
				const next = text[i + 1];
				if (next === '"' || next === '\\') {
					// 只把 \\ 与 \" 视为转义，保留 Windows 路径中的单个反斜杠
					out += next;
					i += 2;
					continue;
				}
			}
			out += ch;
			i++;
		}
		return { value: out, next: i };
	}

	// parseEntities 解析 GoldSrc 的实体字符串
	function parseEntities(text) {
		const entities = [];
		let pos = 0;
		let current = null;
		while (pos < text.length) {
			const ch = text[pos];
			if (ch === '{') {
				current = {};
				entities.push(current);
				pos++;
			} else if (ch === '}') {
				current = null;
				pos++;
			} else if (ch === '"') {
				const keyResult = readQuoted(text, pos);
				pos = keyResult.next;
				if (!current) {
					continue;
				}
				while (pos < text.length && /\s/.test(text[pos])) {
					pos++;
				}
				if (text[pos] !== '"') {
					continue;
				}
				const valueResult = readQuoted(text, pos);
				pos = valueResult.next;
				current[keyResult.value.toLowerCase()] = valueResult.value;
			} else {
				pos++;
			}
		}
		for (let i = 0; i < entities.length; i++) {
			const entity = entities[i];
			entity.classname = entity.classname || '';
			entity._class = entity.classname.toLowerCase();
		}
		return entities;
	}

	// parseVector 解析 "x y z" 形式的向量
	function parseVector(text, fallback) {
		const base = fallback || [0, 0, 0];
		if (typeof text !== 'string') {
			return [base[0], base[1], base[2]];
		}
		const parts = text.trim().split(/\s+/);
		if (parts.length < 3) {
			return [base[0], base[1], base[2]];
		}
		const x = Number(parts[0]);
		const y = Number(parts[1]);
		const z = Number(parts[2]);
		if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
			return [base[0], base[1], base[2]];
		}
		return [x, y, z];
	}

	// parseAngles 解析实体 angles，顺序为 pitch yaw roll
	function parseAngles(text) {
		return parseVector(text, [0, 0, 0]);
	}

	// parseModelIndex 解析实体 model 键中的 "*N" 索引
	function parseModelIndex(text) {
		if (typeof text !== 'string') {
			return -1;
		}
		const trimmed = text.trim();
		if (trimmed.length < 2 || trimmed[0] !== '*') {
			return -1;
		}
		const value = Number(trimmed.slice(1));
		if (!Number.isInteger(value) || value < 0) {
			return -1;
		}
		return value;
	}

	// getWadNames 从 worldspawn 的 wad 键中提取 WAD 文件名
	function getWadNames(entity) {
		if (!entity || typeof entity.wad !== 'string') {
			return [];
		}
		const seen = new Set();
		const out = [];
		const parts = entity.wad.split(/[;,]/);
		for (let i = 0; i < parts.length; i++) {
			const raw = parts[i].trim();
			if (!raw) {
				continue;
			}
			let name = raw.replace(/\\/g, '/');
			name = name.substring(name.lastIndexOf('/') + 1).toLowerCase();
			if (!name.endsWith('.wad')) {
				name += '.wad';
			}
			if (!seen.has(name)) {
				seen.add(name);
				out.push(name);
			}
		}
		return out;
	}

	// basename 取路径最后一段
	function basename(path) {
		if (!path) {
			return '';
		}
		const normalized = String(path).replace(/\\/g, '/');
		return normalized.substring(normalized.lastIndexOf('/') + 1);
	}

	// stripExt 去掉扩展名
	function stripExt(name) {
		const base = basename(name);
		const index = base.lastIndexOf('.');
		if (index <= 0) {
			return base;
		}
		return base.substring(0, index);
	}

	// extOf 取小写扩展名（不含点）
	function extOf(name) {
		const base = basename(name);
		const index = base.lastIndexOf('.');
		if (index < 0) {
			return '';
		}
		return base.substring(index + 1).toLowerCase();
	}

	// isBspFile 判断是否为 bsp 文件
	function isBspFile(file) {
		return !!file && (extOf(file.name) === 'bsp' || extOf(file.webkitRelativePath || '') === 'bsp');
	}

	// isWadFile 判断是否为 wad 文件
	function isWadFile(file) {
		return !!file && (extOf(file.name) === 'wad' || extOf(file.webkitRelativePath || '') === 'wad');
	}

	// formatBytes 把字节数格式化为可读字符串
	function formatBytes(bytes) {
		if (!Number.isFinite(bytes) || bytes < 0) {
			return '-';
		}
		if (bytes < 1024) {
			return bytes + ' B';
		}
		const units = ['KB', 'MB', 'GB'];
		let value = bytes;
		let index = -1;
		do {
			value /= 1024;
			index++;
		} while (value >= 1024 && index < units.length - 1);
		return value.toFixed(value >= 100 ? 0 : 1) + ' ' + units[index];
	}

	// formatNumber 添加千位分隔符
	function formatNumber(value) {
		if (!Number.isFinite(value)) {
			return '-';
		}
		return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	}

	// formatFloat 保留指定小数位
	function formatFloat(value, digits) {
		if (!Number.isFinite(value)) {
			return '-';
		}
		const count = typeof digits === 'number' ? digits : 1;
		return value.toFixed(count);
	}

	// escapeHtml 转义 HTML 特殊字符
	function escapeHtml(text) {
		return String(text)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
	}

	// hashString 计算简单字符串哈希
	function hashString(text) {
		let hash = 2166136261;
		const value = String(text);
		for (let i = 0; i < value.length; i++) {
			hash ^= value.charCodeAt(i);
			hash = Math.imul(hash, 16777619);
		}
		return hash >>> 0;
	}

	// hueFromString 根据字符串得到 0 到 360 的色相
	function hueFromString(text) {
		return hashString(text) % 360;
	}

	// bspToThree 将 BSP 坐标（Z 向上）转换为 three.js 坐标（Y 向上）
	function bspToThree(x, y, z) {
		return [x, z, -y];
	}

	// threeToBsp 将 three.js 坐标转换回 BSP 坐标
	function threeToBsp(x, y, z) {
		return [x, -z, y];
	}

	// readFileBuffer 读取整个文件为 ArrayBuffer
	function readFileBuffer(file) {
		if (file && typeof file.arrayBuffer === 'function') {
			return file.arrayBuffer();
		}
		return new Promise(function (resolve, reject) {
			const reader = new FileReader();
			reader.onload = function () {
				resolve(reader.result);
			};
			reader.onerror = function () {
				reject(reader.error || new Error('读取文件失败'));
			};
			reader.readAsArrayBuffer(file);
		});
	}

	// readFileSlice 读取文件的一部分
	function readFileSlice(file, start, length) {
		const blob = file.slice(start, start + length);
		if (blob && typeof blob.arrayBuffer === 'function') {
			return blob.arrayBuffer();
		}
		return new Promise(function (resolve, reject) {
			const reader = new FileReader();
			reader.onload = function () {
				resolve(reader.result);
			};
			reader.onerror = function () {
				reject(reader.error || new Error('读取文件片段失败'));
			};
			reader.readAsArrayBuffer(blob);
		});
	}

	// naturalCompare 用于文件名排序
	function naturalCompare(a, b) {
		return String(a).localeCompare(String(b), 'zh-CN', {
			numeric: true,
			sensitivity: 'base',
		});
	}

	// hexByte 输出两位十六进制
	function hexByte(value) {
		const text = (value | 0).toString(16).toUpperCase();
		return text.length < 2 ? '0' + text : text;
	}

	const api = {
		clamp: clamp,
		nextFrame: nextFrame,
		sleep: sleep,
		decodeText: decodeText,
		parseEntities: parseEntities,
		parseVector: parseVector,
		parseAngles: parseAngles,
		parseModelIndex: parseModelIndex,
		getWadNames: getWadNames,
		basename: basename,
		stripExt: stripExt,
		extOf: extOf,
		isBspFile: isBspFile,
		isWadFile: isWadFile,
		formatBytes: formatBytes,
		formatNumber: formatNumber,
		formatFloat: formatFloat,
		escapeHtml: escapeHtml,
		hashString: hashString,
		hueFromString: hueFromString,
		bspToThree: bspToThree,
		threeToBsp: threeToBsp,
		readFileBuffer: readFileBuffer,
		readFileSlice: readFileSlice,
		naturalCompare: naturalCompare,
		hexByte: hexByte,
	};

	global.CSV = global.CSV || {};
	global.CSV.util = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
