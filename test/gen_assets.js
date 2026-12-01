/*
 * 生成用于自动化测试的 GoldSrc BSP v30 与 WAD3 资源。
 * 运行：node test/gen_assets.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, 'assets');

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

function clampByte(value) {
	const rounded = Math.round(value);
	if (rounded < 0) {
		return 0;
	}
	if (rounded > 255) {
		return 255;
	}
	return rounded;
}

function makePalette(primary, secondary, accent) {
	const palette = Buffer.alloc(768, 0);
	for (let i = 0; i < 256; i++) {
		const gray = 24 + (i % 64);
		palette[i * 3] = gray;
		palette[i * 3 + 1] = gray;
		palette[i * 3 + 2] = gray;
	}
	function set(index, color) {
		palette[index * 3] = color[0];
		palette[index * 3 + 1] = color[1];
		palette[index * 3 + 2] = color[2];
	}
	set(0, [0, 0, 0]);
	set(1, primary);
	set(2, secondary);
	set(3, accent);
	set(4, [250, 250, 250]);
	set(255, [255, 0, 255]);
	return palette;
}

function patternPixel(x, y, size) {
	// 左上角黑块 + 斜线 + 棋盘格，方便肉眼检查 UV 方向
	if (x < 8 && y < 8) {
		return 0;
	}
	if (Math.abs(x - y) < 2) {
		return 3;
	}
	if (x >= size - 3 || y >= size - 3) {
		return 3;
	}
	const checker = (Math.floor(x / 8) + Math.floor(y / 8)) % 2;
	return checker ? 1 : 2;
}

function buildMipTex(name, width, height, palette, includePalette) {
	const levels = [];
	let totalPixels = 0;
	for (let level = 0; level < 4; level++) {
		const w = Math.max(1, width >> level);
		const h = Math.max(1, height >> level);
		levels.push({ w: w, h: h });
		totalPixels += w * h;
	}
	const headerSize = 40;
	const paletteSize = includePalette ? 2 + 768 : 0;
	const buffer = Buffer.alloc(headerSize + totalPixels + paletteSize);
	buffer.write(name.substring(0, 15), 0, 'latin1');
	buffer.writeUInt32LE(width, 16);
	buffer.writeUInt32LE(height, 20);

	let offset = headerSize;
	for (let level = 0; level < 4; level++) {
		buffer.writeUInt32LE(offset, 24 + level * 4);
		const levelInfo = levels[level];
		const step = 1 << level;
		const masked = name.charAt(0) === '{';
		for (let y = 0; y < levelInfo.h; y++) {
			for (let x = 0; x < levelInfo.w; x++) {
				const sx = Math.min(width - 1, x * step);
				const sy = Math.min(height - 1, y * step);
				let index = patternPixel(sx, sy, width);
				if (masked && ((sx * 7 + sy * 13) % 31) < 7) {
					index = 255;
				}
				buffer[offset + y * levelInfo.w + x] = index;
			}
		}
		offset += levelInfo.w * levelInfo.h;
	}
	if (includePalette) {
		buffer.writeInt16LE(256, offset);
		offset += 2;
		palette.copy(buffer, offset);
	}
	return buffer;
}

function buildExternalHeader(name, width, height) {
	const buffer = Buffer.alloc(40);
	buffer.write(name.substring(0, 15), 0, 'latin1');
	buffer.writeUInt32LE(width, 16);
	buffer.writeUInt32LE(height, 20);
	// offsets[0..3] 都是 0，表示数据在 WAD 中
	return buffer;
}

const TEXTURES = [
	{ name: 'test_floor', palette: makePalette([178, 88, 54], [116, 52, 32], [236, 198, 128]), embedded: true },
	{ name: 'test_ceil', palette: makePalette([120, 130, 138], [66, 76, 86], [220, 220, 200]), embedded: true },
	{ name: 'test_wall', palette: makePalette([64, 112, 164], [36, 64, 104], [150, 210, 250]), embedded: true },
	{ name: 'wadtex', palette: makePalette([70, 150, 86], [34, 90, 52], [190, 245, 160]), embedded: false },
	{ name: '!water1', palette: makePalette([40, 110, 180], [20, 70, 130], [160, 225, 255]), embedded: true },
	{ name: 'test_crate', palette: makePalette([186, 150, 66], [110, 82, 30], [250, 226, 150]), embedded: true },
	{ name: 'test_zone', palette: makePalette([190, 60, 60], [110, 30, 30], [255, 160, 140]), embedded: true },
	{ name: '{mask', palette: makePalette([92, 190, 120], [38, 110, 64], [235, 255, 235]), embedded: true },
	{ name: 'miss_wall', palette: null, embedded: false },
	{ name: 'sky1', palette: null, embedded: false },
];

const textureIndex = new Map();
TEXTURES.forEach(function (texture, index) {
	textureIndex.set(texture.name, index);
});

function tex(name) {
	const index = textureIndex.get(name);
	if (index === undefined) {
		throw new Error('未知纹理：' + name);
	}
	return index;
}

const vertices = [];
const vertexMap = new Map();
const edges = [[0, 0]];
const edgeMap = new Map();
const surfEdges = [];
const texinfos = [];
const planes = [];
const faces = [];
const lightingParts = [];
let lightingOffset = 0;

function addVertex(x, y, z) {
	const key = x.toFixed(3) + ',' + y.toFixed(3) + ',' + z.toFixed(3);
	if (vertexMap.has(key)) {
		return vertexMap.get(key);
	}
	const index = vertices.length;
	vertices.push([x, y, z]);
	vertexMap.set(key, index);
	return index;
}

function addPlane(normal, point) {
	const dist = normal[0] * point[0] + normal[1] * point[1] + normal[2] * point[2];
	let type = 3;
	if (Math.abs(normal[0]) === 1) {
		type = 0;
	} else if (Math.abs(normal[1]) === 1) {
		type = 1;
	} else if (Math.abs(normal[2]) === 1) {
		type = 2;
	}
	planes.push({ normal: normal, dist: dist, type: type });
	return planes.length - 1;
}

function makeLightmap(faceVerts, texinfo, tint) {
	let minS = Infinity;
	let maxS = -Infinity;
	let minT = Infinity;
	let maxT = -Infinity;
	for (let i = 0; i < faceVerts.length; i++) {
		const v = faceVerts[i];
		const s = v[0] * texinfo.s[0] + v[1] * texinfo.s[1] + v[2] * texinfo.s[2] + texinfo.s[3];
		const t = v[0] * texinfo.t[0] + v[1] * texinfo.t[1] + v[2] * texinfo.t[2] + texinfo.t[3];
		minS = Math.min(minS, s);
		maxS = Math.max(maxS, s);
		minT = Math.min(minT, t);
		maxT = Math.max(maxT, t);
	}
	const bminS = Math.floor(minS / 16);
	const bmaxS = Math.ceil(maxS / 16);
	const bminT = Math.floor(minT / 16);
	const bmaxT = Math.ceil(maxT / 16);
	const width = bmaxS - bminS + 1;
	const height = bmaxT - bminT + 1;
	const data = Buffer.alloc(width * height * 3);
	for (let row = 0; row < height; row++) {
		for (let col = 0; col < width; col++) {
			const nx = width > 1 ? col / (width - 1) : 0.5;
			const ny = height > 1 ? row / (height - 1) : 0.5;
			const d1 = Math.hypot(nx - 0.62, ny - 0.38);
			const d2 = Math.hypot(nx - 0.18, ny - 0.82);
			let light = 0.18 + 0.95 * Math.max(0, 1 - d1 * 1.45) + 0.4 * Math.max(0, 1 - d2 * 2.1);
			light = Math.min(1, light);
			light *= 0.9 + 0.1 * Math.sin(col * 0.6 + row * 0.4);
			const index = (row * width + col) * 3;
			data[index] = clampByte(255 * light * tint[0]);
			data[index + 1] = clampByte(255 * light * tint[1]);
			data[index + 2] = clampByte(255 * light * tint[2]);
		}
	}
	const offset = lightingOffset;
	lightingParts.push(data);
	lightingOffset += data.length;
	return offset;
}

function addFace(face) {
	const indices = face.verts.map(function (v) {
		return addVertex(v[0], v[1], v[2]);
	});
	const planeIndex = addPlane(face.normal, face.verts[0]);
	const texinfo = {
		s: face.s,
		t: face.t,
		miptex: tex(face.texture),
		flags: face.flags || 0,
	};
	const texinfoIndex = texinfos.length;
	texinfos.push(texinfo);

	const firstedge = surfEdges.length;
	for (let i = 0; i < indices.length; i++) {
		const a = indices[i];
		const b = indices[(i + 1) % indices.length];
		const key = Math.min(a, b) + ':' + Math.max(a, b);
		if (edgeMap.has(key)) {
			const existing = edgeMap.get(key);
			const surfEdge = existing.v0 === a && existing.v1 === b ? existing.index : -existing.index;
			surfEdges.push(surfEdge);
		} else {
			const index = edges.length;
			edges.push([a, b]);
			edgeMap.set(key, { index: index, v0: a, v1: b });
			surfEdges.push(index);
		}
	}

	let lightofs = -1;
	let styles = [255, 255, 255, 255];
	if (face.light) {
		lightofs = makeLightmap(face.verts, texinfo, face.tint || [1, 0.96, 0.88]);
		styles = [0, 255, 255, 255];
	}
	faces.push({
		planenum: planeIndex,
		side: 0,
		firstedge: firstedge,
		numedges: indices.length,
		texinfo: texinfoIndex,
		styles: styles,
		lightofs: lightofs,
	});
}

const worldFaces = [
	{
		texture: 'test_floor',
		verts: [[-256, -256, 0], [256, -256, 0], [256, 256, 0], [-256, 256, 0]],
		s: [1, 0, 0, 0],
		t: [0, 1, 0, 0],
		normal: [0, 0, 1],
		light: true,
		tint: [1, 0.94, 0.82],
	},
	{
		texture: 'test_ceil',
		verts: [[-256, -256, 256], [-256, 256, 256], [0, 256, 256], [0, -256, 256]],
		s: [1, 0, 0, 0],
		t: [0, 1, 0, 0],
		normal: [0, 0, -1],
		light: true,
		tint: [0.92, 0.96, 1],
	},
	{
		texture: 'sky1',
		verts: [[0, -256, 256], [0, 256, 256], [256, 256, 256], [256, -256, 256]],
		s: [1, 0, 0, 0],
		t: [0, 1, 0, 0],
		normal: [0, 0, -1],
		light: false,
		flags: 1,
	},
	{
		texture: 'test_wall',
		verts: [[-256, -256, 0], [-256, -256, 256], [256, -256, 256], [256, -256, 0]],
		s: [1, 0, 0, 0],
		t: [0, 0, -1, 256],
		normal: [0, 1, 0],
		light: true,
		tint: [0.92, 0.98, 1],
	},
	{
		texture: 'wadtex',
		verts: [[-256, 256, 0], [256, 256, 0], [256, 256, 256], [-256, 256, 256]],
		s: [-1, 0, 0, 256],
		t: [0, 0, -1, 256],
		normal: [0, -1, 0],
		light: true,
		tint: [0.9, 1, 0.92],
	},
	{
		texture: 'test_wall',
		verts: [[-256, -256, 0], [-256, 256, 0], [-256, 256, 256], [-256, -256, 256]],
		s: [0, 1, 0, 0],
		t: [0, 0, -1, 256],
		normal: [1, 0, 0],
		light: true,
		tint: [0.92, 0.98, 1],
	},
	{
		texture: 'miss_wall',
		verts: [[256, 256, 0], [256, -256, 0], [256, -256, 256], [256, 256, 256]],
		s: [0, -1, 0, 256],
		t: [0, 0, -1, 256],
		normal: [-1, 0, 0],
		light: true,
		tint: [1, 0.9, 0.9],
	},
	{
		texture: '!water1',
		verts: [[64, 64, 8], [192, 64, 8], [192, 192, 8], [64, 192, 8]],
		s: [1, 0, 0, 0],
		t: [0, 1, 0, 0],
		normal: [0, 0, 1],
		light: false,
		flags: 1,
	},
	{
		texture: '{mask',
		verts: [[-255, 64, 64], [-255, 192, 64], [-255, 192, 192], [-255, 64, 192]],
		s: [0, 1, 0, -64],
		t: [0, 0, -1, 192],
		normal: [1, 0, 0],
		light: true,
		tint: [0.9, 1, 0.9],
	},
];

for (let i = 0; i < worldFaces.length; i++) {
	addFace(worldFaces[i]);
}
const worldFaceCount = faces.length;

function boxFaces(centerX, centerY, centerZ, halfX, halfY, halfZ, texture) {
	const x0 = centerX - halfX;
	const x1 = centerX + halfX;
	const y0 = centerY - halfY;
	const y1 = centerY + halfY;
	const z0 = centerZ - halfZ;
	const z1 = centerZ + halfZ;
	return [
		{
			texture: texture,
			verts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
			s: [1, 0, 0, 0],
			t: [0, 1, 0, 0],
			normal: [0, 0, 1],
			light: true,
		},
		{
			texture: texture,
			verts: [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
			s: [1, 0, 0, 0],
			t: [0, -1, 0, 0],
			normal: [0, 0, -1],
			light: true,
		},
		{
			texture: texture,
			verts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
			s: [1, 0, 0, 0],
			t: [0, 0, -1, 0],
			normal: [0, -1, 0],
			light: true,
		},
		{
			texture: texture,
			verts: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
			s: [-1, 0, 0, 0],
			t: [0, 0, -1, 0],
			normal: [0, 1, 0],
			light: true,
		},
		{
			texture: texture,
			verts: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
			s: [0, 1, 0, 0],
			t: [0, 0, -1, 0],
			normal: [-1, 0, 0],
			light: true,
		},
		{
			texture: texture,
			verts: [[x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [x1, y0, z0]],
			s: [0, -1, 0, 0],
			t: [0, 0, -1, 0],
			normal: [1, 0, 0],
			light: true,
		},
	];
}

const crateFaces = boxFaces(0, 0, 0, 32, 32, 32, 'test_crate');
crateFaces.forEach(addFace);
const crateFaceCount = crateFaces.length;

const bombFaces = boxFaces(0, 0, 0, 48, 48, 16, 'test_zone');
bombFaces.forEach(function (face) {
	face.light = false;
	addFace(face);
});
const bombFaceCount = bombFaces.length;

// ---------- 纹理 lump ----------
const numTextures = TEXTURES.length;
const textureBlobs = [];
const dataOffsets = new Array(numTextures);
let textureOffset = 4 + numTextures * 4;
for (let i = 0; i < numTextures; i++) {
	const texture = TEXTURES[i];
	let blob;
	if (texture.name === 'sky1') {
		blob = buildExternalHeader('sky1', 256, 128);
	} else if (texture.embedded) {
		blob = buildMipTex(texture.name, 64, 64, texture.palette, true);
	} else {
		blob = buildExternalHeader(texture.name, 64, 64);
	}
	if (textureOffset % 4 !== 0) {
		textureOffset += 4 - (textureOffset % 4);
	}
	dataOffsets[i] = textureOffset;
	textureBlobs.push({ offset: textureOffset, buffer: blob });
	textureOffset += blob.length;
}
const textureLump = Buffer.alloc(textureOffset);
textureLump.writeInt32LE(numTextures, 0);
for (let i = 0; i < numTextures; i++) {
	textureLump.writeInt32LE(dataOffsets[i], 4 + i * 4);
}
textureBlobs.forEach(function (item) {
	item.buffer.copy(textureLump, item.offset);
});

// ---------- 实体 ----------
const entityText = [
	'{',
	'"classname" "worldspawn"',
	'"message" "BSP 预览器测试房间"',
	'"wad" "C:\\SIERRA\\Half-Life\\cstrike\\room.wad"',
	'"skyname" "sky1"',
	'}',
	'{',
	'"classname" "info_player_start"',
	'"origin" "0 128 36"',
	'"angles" "0 180 0"',
	'}',
	'{',
	'"classname" "info_player_deathmatch"',
	'"origin" "128 128 36"',
	'"angles" "0 90 0"',
	'}',
	'{',
	'"classname" "func_wall"',
	'"model" "*1"',
	'"origin" "100 0 32"',
	'"angles" "0 30 0"',
	'}',
	'{',
	'"classname" "func_bomb_target"',
	'"model" "*2"',
	'"origin" "-120 -120 16"',
	'}',
	'{',
	'"classname" "info_target"',
	'"targetname" "test_target"',
	'"origin" "0 -128 40"',
	'}',
	'{',
	'"classname" "light"',
	'"origin" "0 0 200"',
	'"light" "255 255 255 200"',
	'}',
].join('\n');
const entityBuffer = Buffer.concat([Buffer.from(entityText, 'utf8'), Buffer.from([0])]);

// ---------- 各 lump 打包 ----------
function packPlanes() {
	const buffer = Buffer.alloc(planes.length * 20);
	planes.forEach(function (plane, i) {
		const base = i * 20;
		buffer.writeFloatLE(plane.normal[0], base);
		buffer.writeFloatLE(plane.normal[1], base + 4);
		buffer.writeFloatLE(plane.normal[2], base + 8);
		buffer.writeFloatLE(plane.dist, base + 12);
		buffer.writeInt32LE(plane.type, base + 16);
	});
	return buffer;
}

function packTexInfos() {
	const buffer = Buffer.alloc(texinfos.length * 40);
	texinfos.forEach(function (info, i) {
		const base = i * 40;
		for (let j = 0; j < 4; j++) {
			buffer.writeFloatLE(info.s[j], base + j * 4);
			buffer.writeFloatLE(info.t[j], base + 16 + j * 4);
		}
		buffer.writeInt32LE(info.miptex, base + 32);
		buffer.writeInt32LE(info.flags, base + 36);
	});
	return buffer;
}

function packFaces() {
	const buffer = Buffer.alloc(faces.length * 20);
	faces.forEach(function (face, i) {
		const base = i * 20;
		buffer.writeInt16LE(face.planenum, base);
		buffer.writeInt16LE(face.side, base + 2);
		buffer.writeInt32LE(face.firstedge, base + 4);
		buffer.writeInt16LE(face.numedges, base + 8);
		buffer.writeInt16LE(face.texinfo, base + 10);
		for (let j = 0; j < 4; j++) {
			buffer.writeUInt8(face.styles[j], base + 12 + j);
		}
		buffer.writeInt32LE(face.lightofs, base + 16);
	});
	return buffer;
}

function packVertices() {
	const buffer = Buffer.alloc(vertices.length * 12);
	vertices.forEach(function (vertex, i) {
		buffer.writeFloatLE(vertex[0], i * 12);
		buffer.writeFloatLE(vertex[1], i * 12 + 4);
		buffer.writeFloatLE(vertex[2], i * 12 + 8);
	});
	return buffer;
}

function packEdges() {
	const buffer = Buffer.alloc(edges.length * 4);
	edges.forEach(function (edge, i) {
		buffer.writeUInt16LE(edge[0], i * 4);
		buffer.writeUInt16LE(edge[1], i * 4 + 2);
	});
	return buffer;
}

function packSurfEdges() {
	const buffer = Buffer.alloc(surfEdges.length * 4);
	surfEdges.forEach(function (value, i) {
		buffer.writeInt32LE(value, i * 4);
	});
	return buffer;
}

function modelBuffer(mins, maxs, firstface, numfaces) {
	const buffer = Buffer.alloc(64);
	writeVec(mins, buffer, 0);
	writeVec(maxs, buffer, 12);
	writeVec([0, 0, 0], buffer, 24);
	for (let i = 0; i < 4; i++) {
		buffer.writeInt32LE(-1, 36 + i * 4);
	}
	buffer.writeInt32LE(0, 52);
	buffer.writeInt32LE(firstface, 56);
	buffer.writeInt32LE(numfaces, 60);
	return buffer;
}

function writeVec(values, buffer, offset) {
	buffer.writeFloatLE(values[0], offset);
	buffer.writeFloatLE(values[1], offset + 4);
	buffer.writeFloatLE(values[2], offset + 8);
}

function packModels() {
	const models = [];
	models.push(modelBuffer([-256, -256, 0], [256, 256, 256], 0, worldFaceCount));
	models.push(modelBuffer([-32, -32, -32], [32, 32, 32], worldFaceCount, crateFaceCount));
	models.push(modelBuffer([-48, -48, -16], [48, 48, 16], worldFaceCount + crateFaceCount, bombFaceCount));
	return Buffer.concat(models);
}

const lightingBuffer = Buffer.concat(lightingParts);
const lumps = new Array(15).fill(null);
lumps[LUMP_ENTITIES] = entityBuffer;
lumps[LUMP_PLANES] = packPlanes();
lumps[LUMP_TEXTURES] = textureLump;
lumps[LUMP_VERTEXES] = packVertices();
lumps[LUMP_VISIBILITY] = Buffer.alloc(0);
lumps[LUMP_NODES] = Buffer.alloc(0);
lumps[LUMP_TEXINFO] = packTexInfos();
lumps[LUMP_FACES] = packFaces();
lumps[LUMP_LIGHTING] = lightingBuffer;
lumps[LUMP_CLIPNODES] = Buffer.alloc(0);
lumps[LUMP_LEAFS] = Buffer.alloc(0);
lumps[LUMP_MARKSURFACES] = Buffer.alloc(0);
lumps[LUMP_EDGES] = packEdges();
lumps[LUMP_SURFEDGES] = packSurfEdges();
lumps[LUMP_MODELS] = packModels();

const HEADER_SIZE = 4 + 15 * 8;
let totalSize = HEADER_SIZE;
const lumpOffsets = new Array(15).fill(0);
const lumpLengths = new Array(15).fill(0);
for (let i = 0; i < 15; i++) {
	const lump = lumps[i] || Buffer.alloc(0);
	if (totalSize % 4 !== 0) {
		totalSize += 4 - (totalSize % 4);
	}
	lumpOffsets[i] = lump.length ? totalSize : 0;
	lumpLengths[i] = lump.length;
	totalSize += lump.length;
}

const bsp = Buffer.alloc(totalSize, 0);
bsp.writeInt32LE(30, 0);
for (let i = 0; i < 15; i++) {
	bsp.writeInt32LE(lumpOffsets[i], 4 + i * 8);
	bsp.writeInt32LE(lumpLengths[i], 8 + i * 8);
}
for (let i = 0; i < 15; i++) {
	if (lumpLengths[i]) {
		(lumps[i] || Buffer.alloc(0)).copy(bsp, lumpOffsets[i]);
	}
}

// ---------- WAD3 ----------
const wadTexture = TEXTURES[textureIndex.get('wadtex')];
const wadMip = buildMipTex('wadtex', 64, 64, wadTexture.palette, true);
const wadHeaderSize = 12;
const wadDirectorySize = 32;
const wadInfoTable = wadHeaderSize + wadMip.length;
const wad = Buffer.alloc(wadInfoTable + wadDirectorySize, 0);
wad.write('WAD3', 0, 'latin1');
wad.writeInt32LE(1, 4);
wad.writeInt32LE(wadInfoTable, 8);
wadMip.copy(wad, wadHeaderSize);
const dir = wadInfoTable;
wad.writeInt32LE(wadHeaderSize, dir);
wad.writeInt32LE(wadMip.length, dir + 4);
wad.writeInt32LE(wadMip.length, dir + 8);
wad.writeUInt8(0x43, dir + 12);
wad.writeUInt8(0, dir + 13);
wad.writeUInt8(0, dir + 14);
wad.writeUInt8(0, dir + 15);
wad.write('wadtex', dir + 16, 'latin1');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'room.bsp'), bsp);
fs.writeFileSync(path.join(OUT_DIR, 'room.wad'), wad);

console.log('已生成测试资源：');
console.log('  ' + path.join(OUT_DIR, 'room.bsp') + ' (' + bsp.length + ' 字节)');
console.log('  ' + path.join(OUT_DIR, 'room.wad') + ' (' + wad.length + ' 字节)');
console.log('  面：' + faces.length + '，顶点：' + vertices.length + '，边：' + edges.length + '，光照：' + lightingBuffer.length + ' 字节');
