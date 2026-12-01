/*
 * WAD3 / WAD2 读取器。
 *
 * 只读取目录和需要的纹理块，避免把整个 WAD 一次性载入内存。
 * 每个 WAD3 纹理自带 256 色调色板；WAD2 纹理则使用 WAD 中的调色板 lump。
 */
(function (global) {
	'use strict';

	const util = (global.CSV && global.CSV.util) || (typeof require === 'function' ? require('./util.js') : null);

	if (!util) {
		throw new Error('wad.js 需要 util.js');
	}

	const TYP_PALETTE = 0x40;
	const TYP_MIPTEX = 0x43;
	const TYP_MIPTEX_QUAKE = 0x44;

	// readEntryName 读取 WAD 目录项里的名字
	function readEntryName(view, offset) {
		let end = offset;
		const limit = offset + 16;
		while (end < limit && view.getUint8(end) !== 0) {
			end++;
		}
		let name = '';
		for (let i = offset; i < end; i++) {
			name += String.fromCharCode(view.getUint8(i));
		}
		name = name.replace(/\\/g, '/');
		name = name.substring(name.lastIndexOf('/') + 1);
		return name.trim();
	}

	// normalizeTextureName 纹理查找时统一为小写，去掉扩展名
	function normalizeTextureName(name) {
		let value = String(name || '').trim().replace(/\\/g, '/');
		value = value.substring(value.lastIndexOf('/') + 1);
		const lower = value.toLowerCase();
		if (lower.endsWith('.mip')) {
			return lower.substring(0, lower.length - 4);
		}
		return lower;
	}

	// decodeMipTex 把 miptex 数据解码为 RGBA
	function decodeMipTex(bytes, fallbackPalette, forceName) {
		if (!bytes || bytes.byteLength < 40) {
			return null;
		}
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const headerName = readEntryName(view, 0);
		const name = headerName || forceName || '';
		const width = view.getUint32(16, true);
		const height = view.getUint32(20, true);
		if (width <= 0 || height <= 0 || width > 4096 || height > 4096) {
			return null;
		}
		const mip0 = view.getUint32(24, true);
		const pixels = width * height;
		const mipDataSize = Math.floor((pixels * 85) / 64);
		if (mip0 < 40 || mip0 + mipDataSize > bytes.byteLength) {
			return null;
		}
		let palette = null;
		const palettePos = mip0 + mipDataSize;
		if (palettePos + 2 + 768 <= bytes.byteLength) {
			const colorsUsed = view.getUint16(palettePos, true);
			if (colorsUsed === 256) {
				palette = bytes.subarray(palettePos + 2, palettePos + 2 + 768);
			}
		}
		if (!palette) {
			palette = fallbackPalette || null;
		}
		if (!palette || palette.length < 768) {
			return null;
		}

		const masked = name.charAt(0) === '{';
		const data = new Uint8ClampedArray(pixels * 4);
		for (let i = 0; i < pixels; i++) {
			const index = bytes[mip0 + i];
			const pal = index * 3;
			const out = i * 4;
			data[out] = palette[pal];
			data[out + 1] = palette[pal + 1];
			data[out + 2] = palette[pal + 2];
			data[out + 3] = masked && index === 255 ? 0 : 255;
		}
		return {
			width: width,
			height: height,
			data: data,
			masked: masked,
			name: name,
		};
	}

	// WadFile 表示一个 WAD 文件
	class WadFile {
		constructor(file) {
			this.file = file;
			this.name = file.name || 'unknown.wad';
			this.key = this.name + '|' + (file.size || 0) + '|' + (file.lastModified || 0);
			this.numLumps = 0;
			this.textureMap = new Map();
			this.textureCount = 0;
			this.paletteEntry = null;
			this.fallbackPalette = null;
			this.loaded = false;
		}

		// load 读取 WAD 头和目录
		async load() {
			const headerBuffer = await util.readFileSlice(this.file, 0, 12);
			if (headerBuffer.byteLength < 12) {
				throw new Error('WAD 文件太小');
			}
			const headerView = new DataView(headerBuffer);
			let ident = '';
			for (let i = 0; i < 4; i++) {
				ident += String.fromCharCode(headerView.getUint8(i));
			}
			if (ident !== 'WAD3' && ident !== 'WAD2') {
				throw new Error('不是有效的 WAD 文件（标识为 ' + JSON.stringify(ident) + '）');
			}
			const numLumps = headerView.getInt32(4, true);
			const infoTableOfs = headerView.getInt32(8, true);
			if (numLumps <= 0 || numLumps > 65535 || infoTableOfs < 0 || infoTableOfs + numLumps * 32 > this.file.size) {
				throw new Error('WAD 目录异常');
			}
			this.numLumps = numLumps;
			const dirBuffer = await util.readFileSlice(this.file, infoTableOfs, numLumps * 32);
			const dirView = new DataView(dirBuffer);
			for (let i = 0; i < numLumps; i++) {
				const base = i * 32;
				const filepos = dirView.getInt32(base, true);
				const diskSize = dirView.getInt32(base + 4, true);
				const size = dirView.getInt32(base + 8, true);
				const type = dirView.getUint8(base + 12);
				const compression = dirView.getUint8(base + 13);
				const name = readEntryName(dirView, base + 16);
				if (filepos < 0 || size < 0 || filepos + size > this.file.size) {
					continue;
				}
				if (compression !== 0) {
					continue;
				}
				const entry = {
					name: name,
					lowerName: normalizeTextureName(name),
					filepos: filepos,
					size: size,
					diskSize: diskSize,
					type: type,
				};
				if (type === TYP_PALETTE && size >= 768 && !this.paletteEntry) {
					this.paletteEntry = entry;
				}
				if (type === TYP_MIPTEX || type === TYP_MIPTEX_QUAKE) {
					if (!entry.lowerName) {
						continue;
					}
					if (!this.textureMap.has(entry.lowerName)) {
						this.textureMap.set(entry.lowerName, entry);
						this.textureCount++;
					}
				}
			}
			this.loaded = true;
		}

		// getTextureEntry 按名字查纹理目录项
		getTextureEntry(name) {
			return this.textureMap.get(normalizeTextureName(name)) || null;
		}

		// getFallbackPalette 读取 WAD 自带调色板（WAD2 / 部分 WAD3）
		async getFallbackPalette() {
			if (this.fallbackPalette) {
				return this.fallbackPalette;
			}
			if (!this.paletteEntry) {
				return null;
			}
			try {
				const buffer = await util.readFileSlice(this.file, this.paletteEntry.filepos, this.paletteEntry.size);
				const bytes = new Uint8Array(buffer);
				if (bytes.length < 768) {
					return null;
				}
				this.fallbackPalette = bytes.subarray(0, 768);
				return this.fallbackPalette;
			} catch (err) {
				return null;
			}
		}
	}

	// WadManager 管理已载入的多个 WAD
	class WadManager {
		constructor() {
			this.wads = [];
			this.keys = new Set();
			this.preferredNames = [];
			this.imageCache = new Map();
		}

		// addFile 添加一个 WAD 文件
		async addFile(file) {
			const key = (file.name || '') + '|' + (file.size || 0) + '|' + (file.lastModified || 0);
			if (this.keys.has(key)) {
				return { ok: true, duplicate: true, wad: null };
			}
			const wad = new WadFile(file);
			try {
				await wad.load();
			} catch (err) {
				return { ok: false, error: err, wad: null };
			}
			this.keys.add(key);
			this.wads.push(wad);
			return { ok: true, duplicate: false, wad: wad };
		}

		// setPreferredNames 设置 worldspawn 中引用的 WAD 文件名
		setPreferredNames(names) {
			this.preferredNames = Array.isArray(names) ? names.map(function (name) {
				return String(name).toLowerCase();
			}) : [];
		}

		// getOrderedWads 按引擎习惯排序：worldspawn 中靠后的 WAD 优先
		getOrderedWads() {
			const byName = new Map();
			for (let i = 0; i < this.wads.length; i++) {
				const wad = this.wads[i];
				const base = util.basename(wad.name).toLowerCase();
				if (!byName.has(base)) {
					byName.set(base, []);
				}
				byName.get(base).push(wad);
			}
			const ordered = [];
			const used = new Set();
			for (let i = this.preferredNames.length - 1; i >= 0; i--) {
				const list = byName.get(this.preferredNames[i]);
				if (!list) {
					continue;
				}
				for (let j = list.length - 1; j >= 0; j--) {
					if (!used.has(list[j])) {
						used.add(list[j]);
						ordered.push(list[j]);
					}
				}
			}
			for (let i = this.wads.length - 1; i >= 0; i--) {
				if (!used.has(this.wads[i])) {
					used.add(this.wads[i]);
					ordered.push(this.wads[i]);
				}
			}
			return ordered;
		}

		// findTexture 查找纹理目录项
		findTexture(name) {
			const wads = this.getOrderedWads();
			for (let i = 0; i < wads.length; i++) {
				const entry = wads[i].getTextureEntry(name);
				if (entry) {
					return { wad: wads[i], entry: entry };
				}
			}
			return null;
		}

		// getTexture 读取并解码纹理
		async getTexture(name) {
			const ordered = this.getOrderedWads();
			const lower = normalizeTextureName(name);
			for (let i = 0; i < ordered.length; i++) {
				const wad = ordered[i];
				const entry = wad.getTextureEntry(lower);
				if (!entry) {
					continue;
				}
				const cacheKey = wad.key + '|' + entry.lowerName;
				if (this.imageCache.has(cacheKey)) {
					const cached = this.imageCache.get(cacheKey);
					if (cached) {
						return Object.assign({}, cached, { source: wad.name });
					}
					continue;
				}
				try {
					const buffer = await util.readFileSlice(this.fileOf(wad), entry.filepos, entry.size);
					const fallback = await wad.getFallbackPalette();
					const image = decodeMipTex(new Uint8Array(buffer), fallback, entry.lowerName);
					this.imageCache.set(cacheKey, image);
					if (image) {
						return Object.assign({}, image, { source: wad.name });
					}
				} catch (err) {
					this.imageCache.set(cacheKey, null);
					if (typeof console !== 'undefined') {
						console.warn('读取 WAD 纹理失败：' + wad.name + ' / ' + entry.name, err);
					}
				}
			}
			return null;
		}

		// fileOf 取 WAD 对应的 File（便于未来扩展）
		fileOf(wad) {
			return wad.file;
		}

		// getLoadedNames 返回已载入的 WAD 文件名
		getLoadedNames() {
			return this.wads.map(function (wad) {
				return util.basename(wad.name);
			});
		}

		// getTextureCount 返回已载入的纹理数
		getTextureCount() {
			let total = 0;
			for (let i = 0; i < this.wads.length; i++) {
				total += this.wads[i].textureCount;
			}
			return total;
		}

		// clear 清空所有 WAD
		clear() {
			this.wads = [];
			this.keys.clear();
			this.preferredNames = [];
			this.imageCache.clear();
		}
	}

	const api = {
		WadFile: WadFile,
		WadManager: WadManager,
		decodeMipTex: decodeMipTex,
		normalizeTextureName: normalizeTextureName,
	};

	global.CSV = global.CSV || {};
	global.CSV.wad = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
