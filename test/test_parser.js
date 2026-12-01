/*
 * BSP / WAD 解析器测试。
 * 运行前先执行：node test/gen_assets.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { File } = require('node:buffer');

require('../js/util.js');
const bspApi = require('../js/bsp.js');
const wadApi = require('../js/wad.js');
const sceneApi = require('../js/scene.js');
const util = require('../js/util.js');

function toArrayBuffer(buffer) {
	return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

function findTexture(bsp, name) {
	return bsp.textures.find(function (texture) {
		return texture.name === name;
	});
}

async function main() {
	const assets = path.join(__dirname, 'assets');
	const bspPath = path.join(assets, 'room.bsp');
	const wadPath = path.join(assets, 'room.wad');
	assert.ok(fs.existsSync(bspPath), '缺少 room.bsp，请先运行 node test/gen_assets.js');
	assert.ok(fs.existsSync(wadPath), '缺少 room.wad，请先运行 node test/gen_assets.js');

	const bspBuffer = fs.readFileSync(bspPath);
	const bsp = bspApi.parseBSP(toArrayBuffer(bspBuffer), 'room.bsp');

	assert.strictEqual(bsp.version, 30, 'BSP 版本');
	assert.strictEqual(bsp.entities.length, 7, '实体数量');

	const worldspawn = bsp.worldspawn;
	assert.ok(worldspawn, '存在 worldspawn');
	assert.strictEqual(worldspawn.message, 'BSP 预览器测试房间', 'worldspawn message 解码');
	assert.ok(worldspawn.wad.indexOf('\\') >= 0, 'WAD 路径反斜杠应保留');
	assert.deepStrictEqual(util.getWadNames(worldspawn), ['room.wad'], 'WAD 文件名解析');

	const floorTexture = findTexture(bsp, 'test_floor');
	assert.ok(floorTexture, '存在 test_floor');
	assert.strictEqual(floorTexture.width, 64, '纹理宽度');
	assert.strictEqual(floorTexture.height, 64, '纹理高度');
	assert.strictEqual(floorTexture.hasEmbeddedPixels, true, '内嵌纹理数据');
	assert.strictEqual(floorTexture.hasPalette, true, '内嵌调色板');

	const wadTexture = findTexture(bsp, 'wadtex');
	assert.ok(wadTexture, '存在 wadtex');
	assert.strictEqual(wadTexture.hasEmbeddedPixels, false, 'wadtex 不在 BSP 内');

	const missingTexture = findTexture(bsp, 'miss_wall');
	assert.ok(missingTexture, '存在 miss_wall');
	assert.strictEqual(missingTexture.hasEmbeddedPixels, false, 'miss_wall 不在 BSP 内');

	const skyTexture = findTexture(bsp, 'sky1');
	assert.ok(skyTexture, '存在 sky1');
	assert.strictEqual(skyTexture.width, 256, '天空纹理宽度');
	assert.strictEqual(skyTexture.height, 128, '天空纹理高度');

	const maskTexture = findTexture(bsp, '{mask');
	assert.ok(maskTexture, '存在 {mask');
	assert.strictEqual(maskTexture.masked, true, '遮罩纹理标记');
	assert.strictEqual(maskTexture.hasEmbeddedPixels, true, '遮罩纹理内嵌');
	assert.strictEqual(maskTexture.hasPalette, true, '遮罩纹理调色板');

	assert.strictEqual(bsp.models.length, 3, '模型数量');
	assert.strictEqual(bsp.models[0].firstface, 0, '世界模型 firstface');
	assert.strictEqual(bsp.models[0].numfaces, 9, '世界模型面数');
	assert.strictEqual(bsp.models[1].firstface, 9, '刷子模型 firstface');
	assert.strictEqual(bsp.models[1].numfaces, 6, '刷子模型面数');
	assert.strictEqual(bsp.models[2].firstface, 15, '炸弹区模型 firstface');
	assert.strictEqual(bsp.models[2].numfaces, 6, '炸弹区模型面数');

	assert.strictEqual(bsp.faces.length, 21, '总面数');
	const floorPolygon = bsp.getFaceVertexIndices(bsp.faces[0]);
	assert.strictEqual(floorPolygon.length, 4, '地板多边形顶点数');
	const firstVertex = bsp.readVertex(floorPolygon[0], [0, 0, 0]);
	assert.deepStrictEqual(firstVertex, [-256, -256, 0], '地板顶点坐标');

	let negativeSurfEdges = 0;
	for (let i = 0; i < bsp.surfEdgeCount; i++) {
		if (bsp.readSurfEdge(i) < 0) {
			negativeSurfEdges++;
		}
	}
	assert.ok(negativeSurfEdges > 0, '存在反向 surfedge');

	assert.ok(bsp.lighting.length > 0, '存在 lightmap');
	const floorFace = bsp.faces[0];
	assert.ok(floorFace.lightofs >= 0, '地板有 lightofs');
	const floorWidth = 33;
	const floorHeight = 33;
	assert.ok(floorFace.lightofs + floorWidth * floorHeight * 3 <= bsp.lighting.length, '地板 lightmap 范围有效');
	assert.deepStrictEqual(floorFace.styles, [0, 255, 255, 255], '地板光照样式');

	const waterFace = bsp.faces[7];
	assert.strictEqual(waterFace.lightofs, -1, '水面没有 lightmap');
	assert.strictEqual(waterFace.styles[0], 255, '水面没有光照样式');
	const waterInfo = bsp.texinfos[waterFace.texinfo];
	assert.strictEqual(waterInfo.flags & 1, 1, '水面 TEX_SPECIAL');
	assert.strictEqual(bsp.textures[waterInfo.miptex].name, '!water1', '水面纹理名');

	const maskInfo = bsp.texinfos[bsp.faces[8].texinfo];
	assert.strictEqual(bsp.textures[maskInfo.miptex].name, '{mask', '遮罩面纹理名');
	const usedTextures = sceneApi.collectUsedTextureIndices(bsp);
	assert.strictEqual(usedTextures.size, 9, '实际使用的纹理数量');
	assert.strictEqual(usedTextures.has(maskTexture.index), true, '遮罩纹理会被加载');
	assert.strictEqual(usedTextures.has(skyTexture.index), false, '天空纹理不需要加载');

	const crateEntity = bsp.entities.find(function (entity) {
		return entity.classname === 'func_wall';
	});
	assert.ok(crateEntity, '存在 func_wall');
	assert.strictEqual(util.parseModelIndex(crateEntity.model), 1, '刷子模型索引');
	const crateOrigin = util.parseVector(crateEntity.origin, [0, 0, 0]);
	assert.deepStrictEqual(crateOrigin, [100, 0, 32], '刷子实体 origin');

	const spawn = bsp.entities.find(function (entity) {
		return entity.classname === 'info_player_start';
	});
	assert.ok(spawn, '存在出生点');
	assert.strictEqual(spawn._class, 'info_player_start', 'classname 小写索引');

	// WAD 解码
	const wadBuffer = fs.readFileSync(wadPath);
	const wadFile = new File([wadBuffer], 'room.wad');
	const manager = new wadApi.WadManager();
	const addResult = await manager.addFile(wadFile);
	assert.strictEqual(addResult.ok, true, 'WAD 载入成功');
	assert.strictEqual(addResult.wad.textureCount, 1, 'WAD 纹理数量');
	manager.setPreferredNames(['room.wad']);
	const wadImage = await manager.getTexture('wadtex');
	assert.ok(wadImage, '从 WAD 读取 wadtex');
	assert.strictEqual(wadImage.width, 64, 'WAD 纹理宽度');
	assert.strictEqual(wadImage.height, 64, 'WAD 纹理高度');
	assert.strictEqual(wadImage.data.length, 64 * 64 * 4, 'WAD 纹理 RGBA 长度');
	assert.strictEqual(wadImage.masked, false, 'WAD 纹理不是遮罩纹理');
	const missingImage = await manager.getTexture('miss_wall');
	assert.strictEqual(missingImage, null, '缺失纹理返回 null');

	console.log('BSP / WAD 解析测试通过。');
	console.log('  面 ' + bsp.faces.length + '，顶点 ' + bsp.vertexCount + '，反向 surfedge ' + negativeSurfEdges);
	console.log('  纹理 ' + bsp.textures.length + '，lightmap ' + bsp.lighting.length + ' 字节');
	console.log('  WAD 纹理 wadtex ' + wadImage.width + 'x' + wadImage.height);
	console.log('  顶点数 ' + bsp.vertexCount + '，边数 ' + bsp.edgeCount);
}

main().catch(function (err) {
	console.error(err);
	process.exitCode = 1;
});
