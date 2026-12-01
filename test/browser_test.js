/*
 * 浏览器端渲染冒烟测试：加载 room.bsp / room.wad，构建场景并渲染一帧。
 * 通过 document.title 输出 READY / ERROR，便于 headless 截图时判断。
 */
(function () {
	'use strict';

	const statusEl = document.getElementById('status');

	// setStatus 更新页面状态
	function setStatus(text, title) {
		statusEl.textContent = text;
		document.title = title || text.substring(0, 120);
		window.__TEST_STATUS__ = text;
	}

	// fetchBuffer 下载文件
	async function fetchBuffer(url) {
		const response = await fetch(url + '?t=' + Date.now());
		if (!response.ok) {
			throw new Error('HTTP ' + response.status + '：' + url);
		}
		return response.arrayBuffer();
	}

	async function main() {
		const params = new URLSearchParams(window.location.search);
		const mapUrl = params.get('map') || 'assets/room.bsp';
		const wadUrl = params.get('wad') || 'assets/room.wad';

		setStatus('加载资源…');
		const buffers = await Promise.all([fetchBuffer(mapUrl), fetchBuffer(wadUrl)]);
		const bsp = CSV.bsp.parseBSP(buffers[0], 'room.bsp');

		const wadManager = new CSV.wad.WadManager();
		const wadFile = new File([buffers[1]], 'room.wad');
		const addResult = await wadManager.addFile(wadFile);
		if (!addResult.ok) {
			throw addResult.error || new Error('WAD 载入失败');
		}
		wadManager.setPreferredNames(CSV.util.getWadNames(bsp.worldspawn));

		const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
		renderer.setPixelRatio(1);
		renderer.setSize(window.innerWidth, window.innerHeight);
		renderer.outputColorSpace = THREE.SRGBColorSpace;
		renderer.setClearColor(0x0a0f16, 1);
		document.body.appendChild(renderer.domElement);

		const scene = new THREE.Scene();
		scene.background = new THREE.Color(0x0a0f16);
		const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.5, 40000);

		const cameraBsp = CSV.util.bspToThree(-185, -195, 172);
		const targetBsp = CSV.util.bspToThree(80, 70, 78);
		camera.position.set(cameraBsp[0], cameraBsp[1], cameraBsp[2]);
		camera.up.set(0, 1, 0);
		camera.lookAt(targetBsp[0], targetBsp[1], targetBsp[2]);

		const texManager = new CSV.textures.MapTextureManager(bsp, wadManager, renderer);
		const used = CSV.scene.collectUsedTextureIndices(bsp);
		await texManager.resolveAll(used, function (done, total) {
			if (done % 4 === 0 || done === total) {
				setStatus('纹理 ' + done + ' / ' + total);
			}
		});

		const built = CSV.scene.buildMapScene(bsp, texManager, {
			markers: true,
			zones: true,
			showCeilings: params.get('ceil') !== '0',
		});
		if (params.get('plain') === '1') {
			for (let i = 0; i < built.normalMaterials.length; i++) {
				built.normalMaterials[i].map = null;
				built.normalMaterials[i].needsUpdate = true;
			}
		}
		scene.add(built.group);
		renderer.render(scene, camera);

		const result = {
			version: bsp.version,
			faces: bsp.faces.length,
			models: bsp.models.length,
			entities: bsp.entities.length,
			spawns: built.spawns.length,
			zones: built.zones.length,
			textureTotal: texManager.stats.total,
			textureMissing: texManager.stats.missing,
			textureWad: texManager.stats.fromWad,
			textureEmbedded: texManager.stats.embedded,
			renderedFaces: built.stats.facesRendered,
			triangles: built.stats.triangles,
			vertices: built.stats.vertices,
			renderCalls: renderer.info.render.calls,
			renderTriangles: renderer.info.render.triangles,
			webgl: renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1',
			missingTextures: texManager.stats.missingNames,
		};
		window.__TEST_RESULT__ = result;
		setStatus('READY\n' + JSON.stringify(result, null, 2), 'READY');

		requestAnimationFrame(function () {
			renderer.render(scene, camera);
			setStatus('READY\n' + JSON.stringify(result, null, 2), 'READY');
		});
	}

	main().catch(function (err) {
		console.error(err);
		setStatus('ERROR\n' + (err && err.stack ? err.stack : String(err)), 'ERROR');
	});
})();
