/*
 * 地图纹理解析：优先使用 BSP 内嵌纹理，其次查 WAD，最后生成占位纹理。
 */
(function (global) {
	'use strict';

	const util = (global.CSV && global.CSV.util) || (typeof require === 'function' ? require('./util.js') : null);

	if (!util) {
		throw new Error('textures.js 需要 util.js');
	}

	const THREE = global.THREE;

	// hslToRgb 将 HSL 转为 0-255 的 RGB
	function hslToRgb(h, s, l) {
		const hue = ((h % 360) + 360) % 360 / 360;
		if (s === 0) {
			const value = Math.round(l * 255);
			return [value, value, value];
		}
		const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
		const p = 2 * l - q;
		function hueToRgb(t) {
			let value = t;
			if (value < 0) {
				value += 1;
			}
			if (value > 1) {
				value -= 1;
			}
			if (value < 1 / 6) {
				return p + (q - p) * 6 * value;
			}
			if (value < 1 / 2) {
				return q;
			}
			if (value < 2 / 3) {
				return p + (q - p) * (2 / 3 - value) * 6;
			}
			return p;
		}
		return [
			Math.round(hueToRgb(hue + 1 / 3) * 255),
			Math.round(hueToRgb(hue) * 255),
			Math.round(hueToRgb(hue - 1 / 3) * 255),
		];
	}

	// MapTextureManager 负责为一张地图解析所有纹理
	class MapTextureManager {
		constructor(bsp, wadManager, renderer) {
			this.bsp = bsp;
			this.wadManager = wadManager;
			this.renderer = renderer || null;
			this.anisotropy = 1;
			if (renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function') {
				this.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
			}
			this.entries = new Map();
			this.textures = [];
			this.placeholderCache = new Map();
			this.stats = {
				total: 0,
				embedded: 0,
				fromWad: 0,
				missing: 0,
				missingNames: [],
				uniqueNames: 0,
			};
		}

		// decodeEmbedded 解码 BSP 内嵌纹理
		decodeEmbedded(info) {
			if (!info || !info.hasEmbeddedPixels || !info.hasPalette) {
				return null;
			}
			const pixelCount = info.width * info.height;
			if (pixelCount <= 0 || pixelCount > 4096 * 4096) {
				return null;
			}
			try {
				const pixels = new Uint8Array(this.bsp.buffer, info.pixelOffset, pixelCount);
				const palette = new Uint8Array(this.bsp.buffer, info.paletteOffset, 768);
				const masked = info.masked;
				const data = new Uint8ClampedArray(pixelCount * 4);
				for (let i = 0; i < pixelCount; i++) {
					const index = pixels[i];
					const pal = index * 3;
					const out = i * 4;
					data[out] = palette[pal];
					data[out + 1] = palette[pal + 1];
					data[out + 2] = palette[pal + 2];
					data[out + 3] = masked && index === 255 ? 0 : 255;
				}
				return {
					width: info.width,
					height: info.height,
					data: data,
					masked: masked,
					source: 'embedded',
				};
			} catch (err) {
				return null;
			}
		}

		// createTexture 用 RGBA 数据创建 three.js 纹理
		createTexture(image) {
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext('2d');
			context.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
			const texture = new THREE.CanvasTexture(canvas);
			texture.colorSpace = THREE.SRGBColorSpace;
			texture.flipY = false;
			texture.wrapS = THREE.RepeatWrapping;
			texture.wrapT = THREE.RepeatWrapping;
			texture.magFilter = THREE.LinearFilter;
			texture.minFilter = THREE.LinearMipmapLinearFilter;
			texture.generateMipmaps = true;
			texture.anisotropy = this.anisotropy;
			texture.needsUpdate = true;
			this.textures.push(texture);
			return texture;
		}

		// createPlaceholderTexture 为缺失纹理生成带名字的棋盘格
		createPlaceholderTexture(name) {
			const key = String(name || '').toLowerCase();
			if (this.placeholderCache.has(key)) {
				return this.placeholderCache.get(key);
			}
			const size = 128;
			const canvas = document.createElement('canvas');
			canvas.width = size;
			canvas.height = size;
			const context = canvas.getContext('2d');
			const hue = util.hueFromString(key);
			const colorA = hslToRgb(hue, 0.42, 0.32);
			const colorB = hslToRgb(hue, 0.42, 0.22);
			const cell = 16;
			for (let y = 0; y < size; y += cell) {
				for (let x = 0; x < size; x += cell) {
					const odd = ((x / cell) + (y / cell)) % 2 === 1;
					const color = odd ? colorA : colorB;
					context.fillStyle = 'rgb(' + color[0] + ',' + color[1] + ',' + color[2] + ')';
					context.fillRect(x, y, cell, cell);
				}
			}
			context.strokeStyle = 'rgba(255,255,255,0.18)';
			context.lineWidth = 2;
			context.strokeRect(1, 1, size - 2, size - 2);
			context.font = 'bold 11px Consolas, monospace';
			context.textAlign = 'center';
			context.textBaseline = 'middle';
			context.fillStyle = 'rgba(0,0,0,0.55)';
			context.fillText('MISSING', size / 2 + 1, size / 2 - 9 + 1);
			context.fillStyle = 'rgba(255,255,255,0.92)';
			context.fillText('MISSING', size / 2, size / 2 - 9);
			const label = String(name || 'unknown');
			const shortLabel = label.length > 18 ? label.slice(0, 17) + '…' : label;
			context.font = '10px Consolas, monospace';
			context.fillStyle = 'rgba(0,0,0,0.5)';
			context.fillText(shortLabel, size / 2 + 1, size / 2 + 11 + 1);
			context.fillStyle = 'rgba(255,255,255,0.9)';
			context.fillText(shortLabel, size / 2, size / 2 + 11);

			const texture = new THREE.CanvasTexture(canvas);
			texture.colorSpace = THREE.SRGBColorSpace;
			texture.flipY = false;
			texture.wrapS = THREE.RepeatWrapping;
			texture.wrapT = THREE.RepeatWrapping;
			texture.magFilter = THREE.LinearFilter;
			texture.minFilter = THREE.LinearMipmapLinearFilter;
			texture.generateMipmaps = true;
			texture.anisotropy = this.anisotropy;
			texture.needsUpdate = true;
			this.textures.push(texture);
			this.placeholderCache.set(key, texture);
			return texture;
		}

		// resolveOne 解析单个纹理索引
		async resolveOne(index) {
			const info = this.bsp.textures[index] || null;
			const name = info && info.name ? info.name : 'miptex_' + index;
			let image = null;
			let source = 'placeholder';

			if (info) {
				const embedded = this.decodeEmbedded(info);
				if (embedded) {
					image = embedded;
					source = 'embedded';
				}
			}

			if (!image) {
				try {
					const wadImage = await this.wadManager.getTexture(name);
					if (wadImage) {
						image = wadImage;
						source = 'wad';
					}
				} catch (err) {
					image = null;
				}
			}

			let texture = null;
			let width = info && info.width > 0 ? info.width : 64;
			let height = info && info.height > 0 ? info.height : 64;
			let masked = !!(info && info.masked);
			if (image) {
				texture = this.createTexture(image);
				width = image.width;
				height = image.height;
				masked = !!image.masked;
			} else {
				texture = this.createPlaceholderTexture(name);
			}

			const entry = {
				index: index,
				name: name,
				width: width,
				height: height,
				masked: masked,
				texture: texture,
				found: !!image,
				source: source,
			};
			this.entries.set(index, entry);
			return entry;
		}

		// resolveAll 解析所有使用到的纹理索引
		async resolveAll(indices, onProgress) {
			const unique = Array.from(indices).filter(function (index) {
				return Number.isInteger(index) && index >= 0;
			}).sort(function (a, b) {
				return a - b;
			});
			this.stats.total = unique.length;
			let done = 0;
			for (let i = 0; i < unique.length; i++) {
				const entry = await this.resolveOne(unique[i]);
				if (entry.found) {
					if (entry.source === 'embedded') {
						this.stats.embedded++;
					} else if (entry.source === 'wad') {
						this.stats.fromWad++;
					}
				} else {
					this.stats.missing++;
					if (this.stats.missingNames.length < 40) {
						this.stats.missingNames.push(entry.name);
					}
				}
				done++;
				if (typeof onProgress === 'function') {
					onProgress(done, unique.length, entry);
				}
				if (done % 16 === 0) {
					await util.nextFrame();
				}
			}
			this.stats.uniqueNames = new Set(unique.map(function (index) {
				const info = this.bsp.textures[index];
				return info ? info.name.toLowerCase() : 'miptex_' + index;
			}, this)).size;
			return this.entries;
		}

		// get 获取已解析的纹理
		get(index) {
			return this.entries.get(index) || null;
		}

		// dispose 释放本管理器创建的 three.js 纹理
		dispose() {
			for (let i = 0; i < this.textures.length; i++) {
				this.textures[i].dispose();
			}
			this.textures = [];
			this.placeholderCache.clear();
			this.entries.clear();
		}
	}

	const api = {
		MapTextureManager: MapTextureManager,
	};

	global.CSV = global.CSV || {};
	global.CSV.textures = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
