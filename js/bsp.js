/*
 * GoldSrc BSP v30 解析器。
 *
 * 只依赖 v30 的固定结构，不依赖引擎。实体、面、纹理、光照会全部解析，
 * 节点/可见性等数据仅记录数量，预览器不使用。
 */
(function (global) {
	'use strict';

	const util = (global.CSV && global.CSV.util) || (typeof require === 'function' ? require('./util.js') : null);

	if (!util) {
		throw new Error('bsp.js 需要 util.js');
	}

	const LUMP_ENTITIES = 0;
	const LUMP_PLANES = 1;
	const LUMP_TEXTURES = 2;
	const LUMP_VERTEXES = 3;
	const LUMP_VISIBILITY = 4;
	const LUMP_NODES = 5;
	const LUMP_TEXINFO = 6;
	const LUMP_FACES = 7;
	const LUMP_LIGHTING = 8;
	const LUMP_CLIPNODES = 9;
	const LUMP_LEAFS = 10;
	const LUMP_MARKSURFACES = 11;
	const LUMP_EDGES = 12;
	const LUMP_SURFEDGES = 13;
	const LUMP_MODELS = 14;
	const HEADER_LUMPS = 15;
	const BSP_VERSION = 30;

	const FACE_SIZE = 20;
	const TEXINFO_SIZE = 40;
	const PLANE_SIZE = 20;
	const MODEL_SIZE = 64;

	// readFixedString 读取固定长度、以 0 结尾的字符串
	function readFixedString(view, offset, maxLength) {
		let end = offset;
		const limit = offset + maxLength;
		while (end < limit && view.getUint8(end) !== 0) {
			end++;
		}
		let out = '';
		for (let i = offset; i < end; i++) {
			out += String.fromCharCode(view.getUint8(i));
		}
		return out.trim();
	}

	// readLump 获取有效范围内的 lump 信息
	function readLump(view, bufferLength, index) {
		const base = 4 + index * 8;
		const offset = view.getInt32(base, true);
		const length = view.getInt32(base + 4, true);
		if (offset < 0 || length < 0 || offset > bufferLength || offset + length > bufferLength) {
			return { index: index, ofs: 0, len: 0 };
		}
		return { index: index, ofs: offset, len: length };
	}

	// parsePlanes 解析平面
	function parsePlanes(view, lump) {
		const planes = [];
		if (!lump.len) {
			return planes;
		}
		const count = Math.floor(lump.len / PLANE_SIZE);
		for (let i = 0; i < count; i++) {
			const base = lump.ofs + i * PLANE_SIZE;
			planes.push({
				normal: [
					view.getFloat32(base, true),
					view.getFloat32(base + 4, true),
					view.getFloat32(base + 8, true),
				],
				dist: view.getFloat32(base + 12, true),
				type: view.getInt32(base + 16, true),
			});
		}
		return planes;
	}

	// parseTextures 解析 BSP 内嵌纹理头信息
	function parseTextures(view, bufferLength, lump) {
		const textures = [];
		if (!lump || lump.len < 4) {
			return textures;
		}
		const numMipTex = view.getInt32(lump.ofs, true);
		if (numMipTex < 0 || numMipTex > 8192) {
			throw new Error('纹理数量异常：' + numMipTex);
		}
		if (4 + numMipTex * 4 > lump.len) {
			throw new Error('纹理索引表超出 lump 范围');
		}
		const offsets = new Array(numMipTex);
		for (let i = 0; i < numMipTex; i++) {
			offsets[i] = view.getInt32(lump.ofs + 4 + i * 4, true);
		}
		const headerTableEnd = 4 + numMipTex * 4;
		for (let i = 0; i < numMipTex; i++) {
			const rel = offsets[i];
			const info = {
				index: i,
				name: 'miptex_' + i,
				width: 0,
				height: 0,
				masked: false,
				hasEmbeddedPixels: false,
				hasPalette: false,
				pixelOffset: 0,
				paletteOffset: 0,
				mipDataSize: 0,
				headerValid: false,
			};
			if (rel >= headerTableEnd && rel + 40 <= lump.len) {
				const headerAbs = lump.ofs + rel;
				const name = readFixedString(view, headerAbs, 16);
				const width = view.getUint32(headerAbs + 16, true);
				const height = view.getUint32(headerAbs + 20, true);
				const mip0 = view.getUint32(headerAbs + 24, true);
				info.name = name || info.name;
				info.width = width;
				info.height = height;
				info.masked = name.charAt(0) === '{';
				info.headerValid = true;

				const saneSize = width > 0 && height > 0 && width <= 4096 && height <= 4096;
				const pixels = saneSize ? width * height : 0;
				const mipDataSize = saneSize ? Math.floor((pixels * 85) / 64) : 0;
				info.mipDataSize = mipDataSize;

				let availEnd = lump.len;
				for (let j = 0; j < numMipTex; j++) {
					const other = offsets[j];
					if (other > rel && other < availEnd) {
						availEnd = other;
					}
				}
				const avail = availEnd - rel;

				if (saneSize && mip0 >= 40 && mip0 + mipDataSize <= avail) {
					info.hasEmbeddedPixels = true;
					info.pixelOffset = headerAbs + mip0;
					const paletteRel = mip0 + mipDataSize;
					if (paletteRel + 2 + 768 <= avail) {
						const colorsUsed = view.getUint16(headerAbs + paletteRel, true);
						if (colorsUsed === 256) {
							info.hasPalette = true;
							info.paletteOffset = headerAbs + paletteRel + 2;
						}
					}
				}
			}
			textures.push(info);
		}
		return textures;
	}

	// parseTexInfos 解析纹理映射信息
	function parseTexInfos(view, lump) {
		const infos = [];
		if (!lump.len) {
			return infos;
		}
		const count = Math.floor(lump.len / TEXINFO_SIZE);
		for (let i = 0; i < count; i++) {
			const base = lump.ofs + i * TEXINFO_SIZE;
			infos.push({
				s: [
					view.getFloat32(base, true),
					view.getFloat32(base + 4, true),
					view.getFloat32(base + 8, true),
					view.getFloat32(base + 12, true),
				],
				t: [
					view.getFloat32(base + 16, true),
					view.getFloat32(base + 20, true),
					view.getFloat32(base + 24, true),
					view.getFloat32(base + 28, true),
				],
				miptex: view.getInt32(base + 32, true),
				flags: view.getInt32(base + 36, true),
			});
		}
		return infos;
	}

	// parseFaces 解析面
	function parseFaces(view, lump) {
		const faces = [];
		if (!lump.len) {
			return faces;
		}
		const count = Math.floor(lump.len / FACE_SIZE);
		for (let i = 0; i < count; i++) {
			const base = lump.ofs + i * FACE_SIZE;
			faces.push({
				planenum: view.getInt16(base, true),
				side: view.getInt16(base + 2, true),
				firstedge: view.getInt32(base + 4, true),
				numedges: view.getInt16(base + 8, true),
				texinfo: view.getInt16(base + 10, true),
				styles: [
					view.getUint8(base + 12),
					view.getUint8(base + 13),
					view.getUint8(base + 14),
					view.getUint8(base + 15),
				],
				lightofs: view.getInt32(base + 16, true),
			});
		}
		return faces;
	}

	// parseModels 解析模型
	function parseModels(view, lump) {
		const models = [];
		if (!lump.len) {
			return models;
		}
		const count = Math.floor(lump.len / MODEL_SIZE);
		for (let i = 0; i < count; i++) {
			const base = lump.ofs + i * MODEL_SIZE;
			models.push({
				mins: [
					view.getFloat32(base, true),
					view.getFloat32(base + 4, true),
					view.getFloat32(base + 8, true),
				],
				maxs: [
					view.getFloat32(base + 12, true),
					view.getFloat32(base + 16, true),
					view.getFloat32(base + 20, true),
				],
				origin: [
					view.getFloat32(base + 24, true),
					view.getFloat32(base + 28, true),
					view.getFloat32(base + 32, true),
				],
				headnode: [
					view.getInt32(base + 36, true),
					view.getInt32(base + 40, true),
					view.getInt32(base + 44, true),
					view.getInt32(base + 48, true),
				],
				visleafs: view.getInt32(base + 52, true),
				firstface: view.getInt32(base + 56, true),
				numfaces: view.getInt32(base + 60, true),
			});
		}
		return models;
	}

	// parseBSP 解析 BSP 文件
	function parseBSP(arrayBuffer, fileName) {
		if (!arrayBuffer || arrayBuffer.byteLength < 4 + HEADER_LUMPS * 8) {
			throw new Error('文件太小，不是有效的 BSP 文件');
		}
		const view = new DataView(arrayBuffer);
		const version = view.getInt32(0, true);
		if (version !== BSP_VERSION) {
			throw new Error('不支持的 BSP 版本 ' + version + '（仅支持 GoldSrc v30）');
		}

		const lumps = new Array(HEADER_LUMPS);
		for (let i = 0; i < HEADER_LUMPS; i++) {
			lumps[i] = readLump(view, arrayBuffer.byteLength, i);
		}

		const entityLump = lumps[LUMP_ENTITIES];
		let entitiesText = '';
		if (entityLump.len > 0) {
			const bytes = new Uint8Array(arrayBuffer, entityLump.ofs, entityLump.len);
			entitiesText = util.decodeText(bytes);
		}
		const entities = util.parseEntities(entitiesText);
		const worldspawn = entities.find(function (entity) {
			return entity._class === 'worldspawn';
		}) || null;

		const planes = parsePlanes(view, lumps[LUMP_PLANES]);
		const textures = parseTextures(view, arrayBuffer.byteLength, lumps[LUMP_TEXTURES]);
		const texinfos = parseTexInfos(view, lumps[LUMP_TEXINFO]);
		const faces = parseFaces(view, lumps[LUMP_FACES]);
		const models = parseModels(view, lumps[LUMP_MODELS]);

		const vertexLump = lumps[LUMP_VERTEXES];
		const edgeLump = lumps[LUMP_EDGES];
		const surfEdgeLump = lumps[LUMP_SURFEDGES];
		const lightLump = lumps[LUMP_LIGHTING];

		const vertexCount = Math.floor(vertexLump.len / 12);
		const edgeCount = Math.floor(edgeLump.len / 4);
		const surfEdgeCount = Math.floor(surfEdgeLump.len / 4);
		const lighting = lightLump.len > 0 ? new Uint8Array(arrayBuffer, lightLump.ofs, lightLump.len) : new Uint8Array(0);

		const map = {
			version: version,
			fileName: fileName || '',
			fileSize: arrayBuffer.byteLength,
			buffer: arrayBuffer,
			view: view,
			lumps: lumps,
			vertexCount: vertexCount,
			edgeCount: edgeCount,
			surfEdgeCount: surfEdgeCount,
			lighting: lighting,
			planes: planes,
			textures: textures,
			texinfos: texinfos,
			faces: faces,
			models: models,
			entities: entities,
			entitiesText: entitiesText,
			worldspawn: worldspawn,
		};

		// readVertex 读取顶点坐标
		map.readVertex = function (index, out) {
			const target = out || [0, 0, 0];
			if (index < 0 || index >= vertexCount) {
				target[0] = 0;
				target[1] = 0;
				target[2] = 0;
				return target;
			}
			const base = vertexLump.ofs + index * 12;
			target[0] = view.getFloat32(base, true);
			target[1] = view.getFloat32(base + 4, true);
			target[2] = view.getFloat32(base + 8, true);
			return target;
		};

		// readEdge 读取边
		map.readEdge = function (index, out) {
			const target = out || [0, 0];
			if (index < 0 || index >= edgeCount) {
				target[0] = 0;
				target[1] = 0;
				return target;
			}
			const base = edgeLump.ofs + index * 4;
			target[0] = view.getUint16(base, true);
			target[1] = view.getUint16(base + 2, true);
			return target;
		};

		// readSurfEdge 读取有向边
		map.readSurfEdge = function (index) {
			if (index < 0 || index >= surfEdgeCount) {
				return 0;
			}
			return view.getInt32(surfEdgeLump.ofs + index * 4, true);
		};

		// getFaceVertexIndices 根据面得到按顺序排列的顶点索引
		map.getFaceVertexIndices = function (face) {
			const out = [];
			if (!face || face.numedges < 0) {
				return out;
			}
			if (face.firstedge < 0 || face.firstedge + face.numedges > surfEdgeCount) {
				return out;
			}
			const edge = [0, 0];
			for (let i = 0; i < face.numedges; i++) {
				const surfEdge = map.readSurfEdge(face.firstedge + i);
				const edgeIndex = surfEdge >= 0 ? surfEdge : -surfEdge;
				if (edgeIndex < 0 || edgeIndex >= edgeCount) {
					continue;
				}
				map.readEdge(edgeIndex, edge);
				out.push(surfEdge >= 0 ? edge[0] : edge[1]);
			}
			return out;
		};

		// getFaceNormal 计算面的朝向法线
		map.getFaceNormal = function (face, out) {
			const target = out || [0, 0, 1];
			const plane = face ? planes[face.planenum] : null;
			if (!plane) {
				target[0] = 0;
				target[1] = 0;
				target[2] = 1;
				return target;
			}
			const sign = face.side ? -1 : 1;
			target[0] = plane.normal[0] * sign;
			target[1] = plane.normal[1] * sign;
			target[2] = plane.normal[2] * sign;
			return target;
		};

		map.stats = {
			version: version,
			entities: entities.length,
			faces: faces.length,
			models: models.length,
			brushModels: Math.max(0, models.length - 1),
			textures: textures.length,
			vertices: vertexCount,
			edges: edgeCount,
			surfEdges: surfEdgeCount,
			lightingBytes: lighting.length,
			nodes: Math.floor(lumps[LUMP_NODES].len / 24),
			leaves: Math.floor(lumps[LUMP_LEAFS].len / 28),
			visibilityBytes: lumps[LUMP_VISIBILITY].len,
		};

		return map;
	}

	const api = {
		parseBSP: parseBSP,
		LUMP_ENTITIES: LUMP_ENTITIES,
		LUMP_PLANES: LUMP_PLANES,
		LUMP_TEXTURES: LUMP_TEXTURES,
		LUMP_VERTEXES: LUMP_VERTEXES,
		LUMP_VISIBILITY: LUMP_VISIBILITY,
		LUMP_NODES: LUMP_NODES,
		LUMP_TEXINFO: LUMP_TEXINFO,
		LUMP_FACES: LUMP_FACES,
		LUMP_LIGHTING: LUMP_LIGHTING,
		LUMP_CLIPNODES: LUMP_CLIPNODES,
		LUMP_LEAFS: LUMP_LEAFS,
		LUMP_MARKSURFACES: LUMP_MARKSURFACES,
		LUMP_EDGES: LUMP_EDGES,
		LUMP_SURFEDGES: LUMP_SURFEDGES,
		LUMP_MODELS: LUMP_MODELS,
	};

	global.CSV = global.CSV || {};
	global.CSV.bsp = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
