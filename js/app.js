/*
 * 应用入口：文件载入、场景管理、UI 绑定与渲染循环。
 */
(function () {
	'use strict';

	const THREE = window.THREE;
	const CSV = window.CSV;

	if (!THREE || !CSV || !CSV.util || !CSV.bsp || !CSV.wad || !CSV.textures || !CSV.scene || !CSV.controls) {
		showFatal('页面依赖加载失败，请确认 js 目录中的文件完整。');
		return;
	}

	const util = CSV.util;
	const bspApi = CSV.bsp;
	const wadApi = CSV.wad;
	const textureApi = CSV.textures;
	const sceneApi = CSV.scene;
	const controlsApi = CSV.controls;

	// getEl 取 DOM 元素
	function getEl(id) {
		return document.getElementById(id);
	}

	const refs = {
		viewport: getEl('viewport'),
		mapList: getEl('mapList'),
		mapSearch: getEl('mapSearch'),
		entityList: getEl('entityList'),
		entitySearch: getEl('entitySearch'),
		mapInfo: getEl('mapInfo'),
		wadList: getEl('wadList'),
		wadCount: getEl('wadCount'),
		btnAddWad: getEl('btnAddWad'),
		btnOpenFiles: getEl('btnOpenFiles'),
		btnOpenFolder: getEl('btnOpenFolder'),
		btnEmptyFiles: getEl('btnEmptyFiles'),
		btnEmptyFolder: getEl('btnEmptyFolder'),
		btnFit: getEl('btnFit'),
		viewSwitch: getEl('viewSwitch'),
		emptyState: getEl('emptyState'),
		loadingOverlay: getEl('loadingOverlay'),
		loadingText: getEl('loadingText'),
		loadingBar: getEl('loadingBar'),
		dropOverlay: getEl('dropOverlay'),
		warnBar: getEl('warnBar'),
		hintText: getEl('hintText'),
		statusText: getEl('statusText'),
		toastHost: getEl('toastHost'),
		topMapName: getEl('topMapName'),
		topMapMeta: getEl('topMapMeta'),
		filePicker: getEl('filePicker'),
		dirPicker: getEl('dirPicker'),
		wadPicker: getEl('wadPicker'),
	};

	const optionInputs = {
		textures: getEl('optTextures'),
		lighting: getEl('optLighting'),
		wireframe: getEl('optWireframe'),
		markers: getEl('optMarkers'),
		zones: getEl('optZones'),
		showCeilings: getEl('optCeilings'),
	};

	const OPTIONS_KEY = 'cs-preview-options-v1';
	const options = {
		textures: true,
		lighting: true,
		wireframe: false,
		markers: true,
		zones: false,
		showCeilings: true,
	};

	loadOptions();

	const wadManager = new wadApi.WadManager();
	const filePaths = new WeakMap();
	const maps = new Map();
	let current = null;
	let loadSeq = 0;
	let viewMode = 'fly';
	let loadingCount = 0;
	let entityQuery = '';
	let entityRenderTimer = 0;
	let lastStatusTime = 0;

	// showFatal 显示致命错误
	function showFatal(message) {
		const box = document.createElement('div');
		box.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#080b10;color:#ffb3aa;font:14px "Microsoft YaHei",sans-serif;z-index:9999;padding:24px;text-align:center;';
		box.textContent = message;
		document.body.appendChild(box);
	}

	// loadOptions 读取界面选项
	function loadOptions() {
		try {
			const raw = window.localStorage.getItem(OPTIONS_KEY);
			if (!raw) {
				return;
			}
			const data = JSON.parse(raw);
			for (const key in options) {
				if (Object.prototype.hasOwnProperty.call(options, key) && typeof data[key] === 'boolean') {
					options[key] = data[key];
				}
			}
		} catch (err) {
			// localStorage 不可用时忽略
		}
	}

	// saveOptions 保存界面选项
	function saveOptions() {
		try {
			window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
		} catch (err) {
			// 忽略
		}
	}

	let renderer = null;
	try {
		renderer = new THREE.WebGLRenderer({
			antialias: true,
			alpha: true,
			powerPreference: 'high-performance',
		});
	} catch (err) {
		showFatal('无法创建 WebGL 上下文，请确认浏览器已启用硬件加速。');
		return;
	}
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.setClearColor(0x000000, 0);
	renderer.domElement.className = 'gl-canvas';
	refs.viewport.insertBefore(renderer.domElement, refs.viewport.firstChild);
	renderer.domElement.addEventListener('webglcontextlost', function (event) {
		event.preventDefault();
		showToast('WebGL 上下文丢失，请刷新页面。', 'error', 8000);
	});

	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera(70, 1, 1, 60000);
	camera.position.set(0, 280, 900);
	camera.rotation.set(-0.18, 0, 0, 'YXZ');
	camera.up.set(0, 1, 0);

	const orbit = new controlsApi.OrbitControls(camera, renderer.domElement);
	const fly = new controlsApi.FlyControls(camera, renderer.domElement);
	fly.setPose([0, 280, 900], 0, -0.18);
	activateControlsView('fly');

	let lastFrameTime = performance.now();
	const debugMode = new URLSearchParams(window.location.search).has('debug');
	let frameCount = 0;

	// animate 渲染循环
	function animate(now) {
		requestAnimationFrame(animate);
		frameCount++;
		const dt = Math.max(0, Math.min(0.2, (now - lastFrameTime) / 1000));
		lastFrameTime = now;
		if (viewMode === 'fly') {
			fly.update(dt);
		}
		renderer.render(scene, camera);
		if (now - lastStatusTime > 160) {
			lastStatusTime = now;
			updateStatus();
			if (debugMode) {
				updateDebugStatus();
			}
		}
	}
	requestAnimationFrame(animate);

	// updateDebugStatus 调试输出
	function updateDebugStatus() {
		let meshes = 0;
		if (current) {
			current.built.group.traverse(function (object) {
				if (object.isMesh) {
					meshes++;
				}
			});
		}
		const dir = new THREE.Vector3();
		camera.getWorldDirection(dir);
		refs.topMapMeta.textContent = 'DBG f=' + frameCount +
			' calls=' + renderer.info.render.calls +
			' tris=' + renderer.info.render.triangles +
			' meshes=' + meshes +
			' geo=' + renderer.info.memory.geometries +
			' tex=' + renderer.info.memory.textures +
			' cam=' + camera.position.toArray().map(function (v) { return Math.round(v); }).join(',') +
			' dir=' + dir.toArray().map(function (v) { return v.toFixed(2); }).join(',') +
			' asp=' + camera.aspect.toFixed(2);
		window.__CSV_DEBUG__ = {
			frameCount: frameCount,
			meshes: meshes,
			sceneChildren: scene.children.length,
			renderCalls: renderer.info.render.calls,
			renderTriangles: renderer.info.render.triangles,
			cameraPosition: camera.position.toArray(),
			cameraDirection: dir.toArray(),
			cameraAspect: camera.aspect,
			stats: current ? current.built.stats : null,
			render: function () {
				renderer.render(scene, camera);
			},
			setView: function (mode, opts) {
				setViewMode(mode, opts);
				renderer.render(scene, camera);
			},
			getCurrent: function () {
				return current;
			},
			scene: scene,
			camera: camera,
			renderer: renderer,
			orbit: orbit,
			fly: fly,
			three: THREE,
		};
	}

	// resize 更新视口尺寸
	function resize() {
		const width = refs.viewport.clientWidth;
		const height = refs.viewport.clientHeight;
		if (width <= 0 || height <= 0) {
			return;
		}
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		if (viewMode === 'orbit' && orbit.enabled) {
			orbit.apply();
		}
	}

	if (typeof ResizeObserver === 'function') {
		new ResizeObserver(resize).observe(refs.viewport);
	} else {
		window.addEventListener('resize', resize);
	}
	resize();

	// 初始化选项控件
	for (const key in optionInputs) {
		if (!Object.prototype.hasOwnProperty.call(optionInputs, key)) {
			continue;
		}
		const input = optionInputs[key];
		if (input) {
			input.checked = !!options[key];
			input.addEventListener('change', function () {
				options[key] = input.checked;
				saveOptions();
				applyOptions();
			});
		}
	}

	// ---------- 基础 UI ----------

	// escapeHtml 简写
	function esc(value) {
		return util.escapeHtml(value);
	}

	// showToast 显示底部提示
	function showToast(message, type, timeout) {
		if (!message) {
			return;
		}
		while (refs.toastHost.children.length >= 4) {
			refs.toastHost.removeChild(refs.toastHost.firstChild);
		}
		const toast = document.createElement('div');
		toast.className = 'toast ' + (type || '');
		toast.textContent = message;
		refs.toastHost.appendChild(toast);
		requestAnimationFrame(function () {
			toast.classList.add('show');
		});
		const ttl = timeout || (type === 'error' ? 6500 : 3600);
		setTimeout(function () {
			toast.classList.remove('show');
			setTimeout(function () {
				if (toast.parentNode) {
					toast.parentNode.removeChild(toast);
				}
			}, 240);
		}, ttl);
	}

	// showLoading 显示加载遮罩
	function showLoading(text) {
		refs.loadingOverlay.classList.remove('hidden');
		setLoading(text || '正在载入…', null);
	}

	// setLoading 更新加载文案与进度
	function setLoading(text, percent) {
		refs.loadingText.textContent = text || '';
		if (percent === null || percent === undefined || !Number.isFinite(percent)) {
			refs.loadingBar.classList.add('indeterminate');
			refs.loadingBar.style.width = '';
		} else {
			refs.loadingBar.classList.remove('indeterminate');
			refs.loadingBar.style.width = Math.max(0, Math.min(100, percent)) + '%';
		}
	}

	// hideLoading 隐藏加载遮罩
	function hideLoading() {
		refs.loadingOverlay.classList.add('hidden');
		refs.loadingBar.classList.remove('indeterminate');
		refs.loadingBar.style.width = '0%';
	}

	// beginLoading 开始一个可嵌套的加载任务
	function beginLoading(text) {
		loadingCount++;
		showLoading(text);
	}

	// endLoading 结束当前加载任务
	function endLoading() {
		loadingCount = Math.max(0, loadingCount - 1);
		if (loadingCount === 0) {
			hideLoading();
		}
	}

	// applyOptions 应用显示选项
	function applyOptions() {
		if (!current) {
			return;
		}
		const built = current.built;
		for (let i = 0; i < built.normalMaterials.length; i++) {
			const material = built.normalMaterials[i];
			const baseMap = material.userData.baseMap || null;
			const wantedMap = options.textures ? baseMap : null;
			if (material.map !== wantedMap) {
				material.map = wantedMap;
			}
			material.color.setHex(0xffffff);
			material.vertexColors = !!options.lighting;
			material.wireframe = !!options.wireframe;
			material.needsUpdate = true;
		}
		built.markerGroup.visible = !!options.markers;
		built.zonesGroup.visible = !!options.zones;
		for (let i = 0; i < built.ceilingMeshes.length; i++) {
			built.ceilingMeshes[i].visible = !!options.showCeilings;
		}
	}

	// ---------- 相机与视图 ----------

	// activateControlsView 启用对应控制器并更新界面
	function activateControlsView(mode) {
		viewMode = mode;
		if (mode === 'fly') {
			orbit.setEnabled(false);
			fly.setEnabled(true);
		} else {
			fly.setEnabled(false);
			orbit.setEnabled(true);
		}
		refs.viewport.classList.toggle('mode-fly', mode === 'fly');
		refs.viewport.classList.toggle('mode-orbit', mode === 'orbit');
		const buttons = refs.viewSwitch.querySelectorAll('button');
		for (let i = 0; i < buttons.length; i++) {
			buttons[i].classList.toggle('active', buttons[i].dataset.view === mode);
		}
		updateHint();
	}

	// updateHint 更新底部操作提示
	function updateHint() {
		if (viewMode === 'fly') {
			refs.hintText.textContent = 'WASD 移动 · 空格/C 升降 · Shift 加速 · 拖动转向 · 点击锁定鼠标 · Esc 解锁';
		} else {
			refs.hintText.textContent = '左键旋转 · 右键平移 · 滚轮缩放 · 双击画面进入漫游';
		}
	}

	// updateStatus 更新相机坐标状态
	function updateStatus() {
		const pos = camera.position;
		const bsp = util.threeToBsp(pos.x, pos.y, pos.z);
		let text = 'X ' + Math.round(bsp[0]) + '  Y ' + Math.round(bsp[1]) + '  Z ' + Math.round(bsp[2]);
		if (viewMode === 'orbit') {
			text += '  ·  距离 ' + Math.round(orbit.radius);
		} else {
			text += '  ·  速度 ' + Math.round(fly.moveSpeed);
			if (!fly.pointerLocked) {
				text += '  ·  鼠标未锁定';
			}
		}
		refs.statusText.textContent = text;
	}

	// chooseSpawn 选择最合适的出生点
	function chooseSpawn(spawns) {
		if (!spawns || !spawns.length) {
			return null;
		}
		const order = [
			'info_player_start',
			'info_player_deathmatch',
			'info_player_counterterrorist',
			'info_player_terrorist',
			'info_player_vip',
		];
		for (let i = 0; i < order.length; i++) {
			for (let j = 0; j < spawns.length; j++) {
				if (spawns[j].classLower === order[i]) {
					return spawns[j];
				}
			}
		}
		return spawns[0];
	}

	// setViewMode 切换视图模式
	function setViewMode(mode, opts) {
		const previous = viewMode;
		const optionsLocal = opts || {};
		activateControlsView(mode);
		if (mode === 'fly') {
			if (optionsLocal.spawn) {
				fly.setFromSpawn(optionsLocal.spawn);
			} else if (optionsLocal.position) {
				fly.setPose(optionsLocal.position, optionsLocal.yaw || 0, optionsLocal.pitch || 0);
			} else if (previous === 'orbit') {
				const direction = new THREE.Vector3();
				camera.getWorldDirection(direction);
				const yaw = Math.atan2(-direction.x, -direction.z);
				const pitch = Math.asin(Math.max(-1, Math.min(1, direction.y)));
				fly.setPose(
					[camera.position.x, camera.position.y, camera.position.z],
					yaw,
					pitch
				);
			}
		} else {
			if (optionsLocal.fit && current) {
				orbit.fitBox(current.built.bounds);
			} else if (previous === 'fly') {
				const direction = new THREE.Vector3();
				camera.getWorldDirection(direction);
				const target = camera.position.clone().addScaledVector(direction, 420);
				orbit.target.copy(target);
				orbit.radius = 420;
				const offset = camera.position.clone().sub(target);
				orbit.radius = Math.max(orbit.minRadius, offset.length());
				orbit.phi = Math.acos(Math.max(-1, Math.min(1, offset.y / orbit.radius)));
				orbit.theta = Math.atan2(offset.x, offset.z);
				orbit.apply();
			}
		}
		updateStatus();
	}

	// snapshotCamera 保存当前相机状态
	function snapshotCamera() {
		return {
			mode: viewMode,
			fly: fly.getState(),
			orbit: orbit.getState(),
		};
	}

	// restoreCamera 恢复相机状态
	function restoreCamera(snapshot) {
		if (!snapshot) {
			return;
		}
		if (snapshot.mode === 'orbit') {
			activateControlsView('orbit');
			orbit.setState(snapshot.orbit);
		} else {
			activateControlsView('fly');
			fly.setState(snapshot.fly);
		}
		updateStatus();
	}

	// resetView 复位视角
	function resetView() {
		if (!current) {
			return;
		}
		if (viewMode === 'orbit') {
			setViewMode('orbit', { fit: true });
		} else {
			const spawn = chooseSpawn(current.built.spawns);
			if (spawn) {
				setViewMode('fly', { spawn: spawn });
			} else {
				setViewMode('orbit', { fit: true });
			}
		}
	}

	// jumpToEntity 定位到实体位置
	function jumpToEntity(index) {
		if (!current || index < 0 || index >= current.bsp.entities.length) {
			return;
		}
		const entity = current.bsp.entities[index];
		const spawn = current.built.spawns.find(function (item) {
			return item.index === index;
		});
		activateControlsView('fly');
		if (spawn) {
			fly.setFromSpawn(spawn);
			showToast('已定位到 ' + (spawn.label || spawn.classname) + '（' + spawn.classname + '）', 'info');
		} else {
			const origin = util.parseVector(entity.origin, [0, 0, 0]);
			const position = util.bspToThree(origin[0], origin[1], origin[2] + 40);
			const center = current.built.bounds.getCenter(new THREE.Vector3());
			const direction = center.sub(new THREE.Vector3(position[0], position[1], position[2]));
			const state = fly.getState();
			if (direction.lengthSq() > 1) {
				direction.normalize();
				const yaw = Math.atan2(-direction.x, -direction.z);
				const pitch = Math.asin(Math.max(-1, Math.min(1, direction.y)));
				fly.setPose(position, yaw, pitch);
			} else {
				fly.setPose(position, state.yaw, state.pitch);
			}
			showToast('已定位到 ' + (entity.classname || '实体') + ' 的 origin', 'info');
		}
		updateStatus();
	}

	// ---------- 文件与地图列表 ----------

	// filePathOf 获取文件相对路径
	function filePathOf(file) {
		return filePaths.get(file) || file.webkitRelativePath || file.name || 'unknown';
	}

	// mapKeyOf 生成地图唯一键
	function mapKeyOf(file) {
		const path = String(filePathOf(file)).replace(/\\/g, '/').toLowerCase();
		return path + '|' + (file.size || 0) + '|' + (file.lastModified || 0);
	}

	// mapDirOf 取路径中的目录部分
	function mapDirOf(path) {
		const normalized = String(path || '').replace(/\\/g, '/');
		const index = normalized.lastIndexOf('/');
		if (index <= 0) {
			return '本地文件';
		}
		return normalized.substring(0, index);
	}

	// addMapFiles 把 BSP 文件加入地图库
	function addMapFiles(files) {
		const entries = [];
		let added = 0;
		for (let i = 0; i < files.length; i++) {
			const file = files[i];
			if (!util.isBspFile(file)) {
				continue;
			}
			const key = mapKeyOf(file);
			let entry = maps.get(key);
			if (!entry) {
				const path = filePathOf(file);
				entry = {
					key: key,
					file: file,
					name: util.stripExt(file.name),
					fileName: file.name,
					path: path,
					dir: mapDirOf(path),
					size: file.size || 0,
				};
				maps.set(key, entry);
				added++;
			}
			entries.push(entry);
		}
		return { entries: entries, added: added };
	}

	// renderMapList 渲染左侧地图列表
	function renderMapList() {
		const query = refs.mapSearch.value.trim().toLowerCase();
		const list = Array.from(maps.values()).filter(function (entry) {
			if (!query) {
				return true;
			}
			return entry.name.toLowerCase().indexOf(query) >= 0 ||
				entry.path.toLowerCase().indexOf(query) >= 0;
		});
		list.sort(function (a, b) {
			return util.naturalCompare(a.path, b.path);
		});
		const fragment = document.createDocumentFragment();
		if (!list.length) {
			const note = document.createElement('div');
			note.className = 'empty-note';
			note.textContent = maps.size ? '没有匹配的地图。' : '还没有地图。拖入 .bsp，或点击“打开文件夹”。';
			fragment.appendChild(note);
		} else {
			for (let i = 0; i < list.length; i++) {
				const entry = list[i];
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'map-item' + (current && current.entry.key === entry.key ? ' active' : '');
				button.dataset.key = entry.key;

				const name = document.createElement('span');
				name.className = 'map-item-name';
				name.textContent = entry.name;

				const meta = document.createElement('span');
				meta.className = 'map-item-meta';
				const dir = document.createElement('span');
				dir.textContent = entry.dir;
				const size = document.createElement('span');
				size.textContent = util.formatBytes(entry.size);
				meta.appendChild(dir);
				meta.appendChild(size);

				button.appendChild(name);
				button.appendChild(meta);
				if (current && current.entry.key === entry.key) {
					const badge = document.createElement('span');
					badge.className = 'map-item-badge';
					badge.textContent = '当前';
					button.appendChild(badge);
				}
				fragment.appendChild(button);
			}
		}
		if (refs.mapList.replaceChildren) {
			refs.mapList.replaceChildren(fragment);
		} else {
			refs.mapList.innerHTML = '';
			refs.mapList.appendChild(fragment);
		}
	}

	// renderWadUI 渲染 WAD 资源区域
	function renderWadUI() {
		const names = wadManager.getLoadedNames();
		const textureCount = wadManager.getTextureCount();
		refs.wadCount.textContent = names.length ? (names.length + ' 个 · ' + util.formatNumber(textureCount) + ' 纹理') : '0';
		const fragment = document.createDocumentFragment();
		if (!names.length) {
			const empty = document.createElement('span');
			empty.className = 'wad-empty';
			empty.textContent = '尚未载入 WAD（BSP 内嵌纹理仍可显示）';
			fragment.appendChild(empty);
		} else {
			for (let i = 0; i < names.length; i++) {
				const chip = document.createElement('span');
				chip.className = 'wad-chip';
				chip.textContent = names[i];
				chip.title = names[i];
				fragment.appendChild(chip);
			}
		}
		if (refs.wadList.replaceChildren) {
			refs.wadList.replaceChildren(fragment);
		} else {
			refs.wadList.innerHTML = '';
			refs.wadList.appendChild(fragment);
		}
	}

	// ---------- 信息面板 ----------

	// statHtml 生成统计卡片
	function statHtml(label, value, small) {
		return '<div class="stat"><div class="stat-label">' + esc(label) + '</div><div class="stat-value' +
			(small ? ' small' : '') + '">' + esc(value) + '</div></div>';
	}

	// kvHtml 生成键值行
	function kvHtml(key, value) {
		return '<div class="kv-row"><span class="kv-key">' + esc(key) + '</span><span class="kv-val">' +
			(value ? esc(value) : '<span style="color:#5d6c7f">—</span>') + '</span></div>';
	}

	// renderInfo 渲染信息面板
	function renderInfo() {
		if (!current) {
			refs.mapInfo.innerHTML = '<div class="empty-note">载入地图后显示地图统计、worldspawn 信息和缺失资源提示。</div>';
			return;
		}
		const bsp = current.bsp;
		const built = current.built;
		const texStats = current.texManager.stats;
		const size = built.bounds.getSize(new THREE.Vector3());
		const dimensions = Math.round(size.x) + ' × ' + Math.round(size.z) + ' × ' + Math.round(size.y);
		const worldspawn = bsp.worldspawn || {};
		const missingWads = current.missingWads || [];
		const loadedNames = wadManager.getLoadedNames().map(function (name) {
			return name.toLowerCase();
		});
		const missingWadSet = new Set(missingWads.map(function (name) {
			return name.toLowerCase();
		}));

		let html = '';
		html += '<div class="info-title"><strong>' + esc(current.entry.fileName) + '</strong><span>' +
			esc(current.entry.path) + ' · ' + esc(util.formatBytes(current.entry.size)) + '</span></div>';

		html += '<div class="info-section"><h3>概况</h3><div class="stat-grid">';
		html += statHtml('可见面 / 总面', built.stats.facesRendered + ' / ' + bsp.faces.length);
		html += statHtml('三角形', util.formatNumber(built.stats.triangles));
		html += statHtml('实体', util.formatNumber(bsp.entities.length));
		html += statHtml('刷子模型', util.formatNumber(built.stats.brushModelsRendered));
		html += statHtml('纹理 / 缺失', texStats.total + ' / ' + texStats.missing);
		html += statHtml('尺寸 宽×深×高', dimensions, true);
		html += statHtml('顶点', util.formatNumber(built.stats.vertices));
		html += statHtml('光照面', util.formatNumber(built.stats.lightmappedFaces));
		html += '</div></div>';

		html += '<div class="info-section"><h3>worldspawn</h3>';
		html += kvHtml('message', worldspawn.message || '');
		html += kvHtml('skyname', worldspawn.skyname || '');
		html += kvHtml('版本', 'BSP v' + bsp.version);
		if (bsp.worldspawn && typeof worldspawn.wad === 'string' && worldspawn.wad.trim()) {
			const wadNames = util.getWadNames(worldspawn);
			html += '<div class="kv-row"><span class="kv-key">WAD</span><span class="kv-val"><div class="chip-list">';
			for (let i = 0; i < wadNames.length; i++) {
				const name = wadNames[i];
				const missing = missingWadSet.has(name.toLowerCase());
				html += '<span class="mini-chip' + (missing ? ' missing' : '') + '" title="' +
					esc(name) + '">' + esc(name) + '</span>';
			}
			html += '</div></span></div>';
		} else {
			html += kvHtml('WAD', '未指定');
		}
		if (missingWads.length) {
			html += '<div class="hint" style="color:#f0b429">缺少 ' + missingWads.length +
				' 个 WAD：' + esc(missingWads.join('、')) + '</div>';
		}
		if (loadedNames.length === 0) {
			html += '<div class="hint">当前没有载入任何 WAD。可点击下方按钮添加，或直接拖入 WAD 文件。</div>';
		}
		html += '<div class="info-actions"><button type="button" class="btn small" data-action="add-wad">添加 WAD…</button>' +
			'<button type="button" class="btn small" data-action="reload">重新载入</button></div>';
		html += '</div>';

		html += '<div class="info-section"><h3>纹理来源</h3><div class="chip-list">';
		html += '<span class="mini-chip embedded">内嵌 ' + texStats.embedded + '</span>';
		html += '<span class="mini-chip">WAD ' + texStats.fromWad + '</span>';
		html += '<span class="mini-chip' + (texStats.missing ? ' missing' : '') + '">占位 ' + texStats.missing + '</span>';
		html += '</div>';
		if (texStats.missingNames.length) {
			html += '<div class="hint">缺失纹理示例：' + esc(texStats.missingNames.slice(0, 12).join('、')) + '</div>';
			html += '<div class="chip-list">';
			for (let i = 0; i < texStats.missingNames.length && i < 16; i++) {
				html += '<span class="mini-chip missing" title="' + esc(texStats.missingNames[i]) + '">' +
					esc(texStats.missingNames[i]) + '</span>';
			}
			html += '</div>';
		} else {
			html += '<div class="hint">所有使用到的纹理均已找到。</div>';
		}
		html += '</div>';

		html += '<div class="info-section"><h3>场景结构</h3><div class="stat-grid">';
		html += statHtml('天空面', util.formatNumber(built.stats.skyFaces));
		html += statHtml('液体面', util.formatNumber(built.stats.liquidFaces));
		html += statHtml('出生点', util.formatNumber(built.spawns.length));
		html += statHtml('区域', util.formatNumber(built.zones.length));
		html += statHtml('顶点缓存', util.formatNumber(bsp.stats.vertices));
		html += statHtml('模型数', util.formatNumber(bsp.stats.models));
		html += '</div></div>';

		html += '<div class="info-section"><h3>快捷操作</h3><div class="info-actions">';
		html += '<button type="button" class="btn small" data-action="jump-spawn">定位到出生点</button>';
		html += '<button type="button" class="btn small" data-action="fit-view">全图视角</button>';
		html += '</div><div class="hint">漫游模式：拖动画面转向，点击锁定鼠标，WASD 移动，空格/C 升降。环绕模式：左键旋转、右键平移、滚轮缩放。</div></div>';

		refs.mapInfo.innerHTML = html;
	}

	// renderWarnBar 渲染顶部资源警告
	function renderWarnBar() {
		if (!current) {
			refs.warnBar.classList.add('hidden');
			return;
		}
		const missingWads = current.missingWads || [];
		const missingTex = current.texManager.stats.missing;
		if (!missingTex) {
			refs.warnBar.classList.add('hidden');
			return;
		}
		let message = '';
		if (missingWads.length) {
			const preview = missingWads.slice(0, 3).join('、');
			message = '缺少 WAD：' + preview + (missingWads.length > 3 ? ' 等 ' + missingWads.length + ' 个' : '') +
				'，' + missingTex + ' 个纹理显示为占位。';
		} else {
			message = missingTex + ' 个纹理未找到，可能缺少 WAD 或纹理不在已载入资源中。';
		}
		refs.warnBar.innerHTML = '<span class="warn-text">' + esc(message) +
			'</span><button type="button" class="btn" data-action="add-wad">添加 WAD…</button>';
		refs.warnBar.classList.remove('hidden');
	}

	// ---------- 实体面板 ----------

	// renderEntityList 渲染实体分组
	function renderEntityList() {
		if (!current) {
			refs.entityList.innerHTML = '<div class="empty-note">载入地图后显示实体列表。</div>';
			return;
		}
		const bsp = current.bsp;
		const query = entityQuery.trim().toLowerCase();
		const spawnByIndex = new Map();
		for (let i = 0; i < current.built.spawns.length; i++) {
			spawnByIndex.set(current.built.spawns[i].index, current.built.spawns[i]);
		}

		const groups = new Map();
		let matched = 0;
		for (let i = 0; i < bsp.entities.length; i++) {
			const entity = bsp.entities[i];
			const haystack = (entity.classname + ' ' + (entity.targetname || '') + ' ' + (entity.model || '') +
				' ' + (entity.origin || '')).toLowerCase();
			if (query && haystack.indexOf(query) < 0) {
				continue;
			}
			matched++;
			const cls = entity.classname || '(无 classname)';
			if (!groups.has(cls)) {
				groups.set(cls, []);
			}
			groups.get(cls).push({ entity: entity, index: i });
		}
		const groupList = Array.from(groups.entries());
		groupList.sort(function (a, b) {
			if (b[1].length !== a[1].length) {
				return b[1].length - a[1].length;
			}
			return util.naturalCompare(a[0], b[0]);
		});

		const fragment = document.createDocumentFragment();
		const summary = document.createElement('div');
		summary.className = 'entity-summary';
		const summaryLeft = document.createElement('span');
		summaryLeft.textContent = '共 ' + util.formatNumber(bsp.entities.length) + ' 个实体';
		const summaryRight = document.createElement('span');
		summaryRight.textContent = query ? '匹配 ' + matched : groupList.length + ' 类';
		summary.appendChild(summaryLeft);
		summary.appendChild(summaryRight);
		fragment.appendChild(summary);

		if (!groupList.length) {
			const note = document.createElement('div');
			note.className = 'empty-note';
			note.textContent = '没有匹配的实体。';
			fragment.appendChild(note);
		}

		for (let g = 0; g < groupList.length; g++) {
			const className = groupList[g][0];
			const items = groupList[g][1];
			const details = document.createElement('details');
			details.className = 'entity-group';
			const sum = document.createElement('summary');
			const classEl = document.createElement('span');
			classEl.className = 'entity-class';
			classEl.textContent = className;
			const countEl = document.createElement('span');
			countEl.className = 'entity-count';
			countEl.textContent = String(items.length);
			sum.appendChild(classEl);
			sum.appendChild(countEl);
			details.appendChild(sum);

			const instances = document.createElement('div');
			instances.className = 'entity-instances';
			const limit = Math.min(items.length, 40);
			for (let i = 0; i < limit; i++) {
				const item = items[i];
				const row = document.createElement('div');
				row.className = 'entity-inst';
				const indexTag = document.createElement('span');
				indexTag.className = 'tag';
				indexTag.textContent = '#' + (item.index + 1);
				row.appendChild(indexTag);
				const code = document.createElement('code');
				if (item.entity.origin) {
					code.textContent = 'origin ' + item.entity.origin;
				} else if (item.entity.model) {
					code.textContent = 'model ' + item.entity.model;
				} else {
					code.textContent = '—';
				}
				row.appendChild(code);
				const spawn = spawnByIndex.get(item.index);
				if (spawn || item.entity.origin) {
					const button = document.createElement('button');
					button.type = 'button';
					button.className = 'btn small';
					button.dataset.entityIndex = String(item.index);
					button.textContent = spawn ? '前往' : '定位';
					row.appendChild(button);
				}
				instances.appendChild(row);
			}
			if (items.length > limit) {
				const more = document.createElement('div');
				more.className = 'entity-more';
				more.textContent = '仅显示前 ' + limit + ' 个，共 ' + items.length + ' 个';
				instances.appendChild(more);
			}
			details.appendChild(instances);
			fragment.appendChild(details);
		}

		if (refs.entityList.replaceChildren) {
			refs.entityList.replaceChildren(fragment);
		} else {
			refs.entityList.innerHTML = '';
			refs.entityList.appendChild(fragment);
		}
	}

	// ---------- 提示与顶部状态 ----------

	// updateTopBar 更新顶部地图名称与统计
	function updateTopBar() {
		if (!current) {
			refs.topMapName.textContent = '未载入地图';
			refs.topMapMeta.textContent = '拖入 .bsp 或选择 cstrike 文件夹开始';
			return;
		}
		const texStats = current.texManager.stats;
		refs.topMapName.textContent = current.entry.fileName;
		refs.topMapMeta.textContent = current.bsp.faces.length + ' 面 · ' +
			current.bsp.entities.length + ' 实体 · ' +
			(texStats.missing ? texStats.missing + ' 纹理缺失' : '纹理完整');
	}

	// updateAllUI 刷新所有面板
	function updateAllUI() {
		renderMapList();
		renderWadUI();
		renderInfo();
		renderEntityList();
		renderWarnBar();
		updateTopBar();
	}

	// computeMissingWads 计算 worldspawn 引用但未载入的 WAD
	function computeMissingWads() {
		if (!current) {
			return;
		}
		const loaded = new Set(wadManager.getLoadedNames().map(function (name) {
			return name.toLowerCase();
		}));
		current.missingWads = current.wadNames.filter(function (name) {
			return !loaded.has(name.toLowerCase());
		});
	}

	// ---------- 地图加载 ----------

	// disposeCurrent 释放当前地图占用的资源
	function disposeCurrent() {
		if (!current) {
			return;
		}
		scene.remove(current.built.group);
		current.built.dispose();
		current.texManager.dispose();
		current = null;
	}

	// loadMap 载入一张地图
	async function loadMap(entry, opts) {
		if (!entry) {
			return;
		}
		const localOptions = opts || {};
		const seq = ++loadSeq;
		const cameraSnapshot = localOptions.preserveCamera ? snapshotCamera() : null;
		let pendingTexManager = null;
		let pendingBuilt = null;
		beginLoading('读取 ' + entry.fileName + '…');
		try {
			const buffer = await util.readFileBuffer(entry.file);
			if (seq !== loadSeq) {
				return;
			}
			setLoading('解析 BSP…', null);
			await util.nextFrame();
			const bsp = bspApi.parseBSP(buffer, entry.fileName);
			const wadNames = util.getWadNames(bsp.worldspawn);
			wadManager.setPreferredNames(wadNames);
			const usedTextures = sceneApi.collectUsedTextureIndices(bsp);
			const texManager = new textureApi.MapTextureManager(bsp, wadManager, renderer);
			pendingTexManager = texManager;
			await texManager.resolveAll(usedTextures, function (done, total) {
				if (seq === loadSeq) {
					setLoading('加载纹理 ' + done + ' / ' + total + '…', total > 0 ? (done / total) * 100 : 100);
				}
			});
			if (seq !== loadSeq) {
				texManager.dispose();
				pendingTexManager = null;
				return;
			}
			setLoading('构建几何…', 100);
			await util.nextFrame();
			const built = sceneApi.buildMapScene(bsp, texManager, options);
			pendingBuilt = built;
			if (seq !== loadSeq) {
				built.dispose();
				texManager.dispose();
				pendingBuilt = null;
				pendingTexManager = null;
				return;
			}
			const next = {
				entry: entry,
				bsp: bsp,
				texManager: texManager,
				built: built,
				wadNames: wadNames,
				missingWads: [],
			};
			disposeCurrent();
			current = next;
			pendingTexManager = null;
			pendingBuilt = null;
			scene.add(built.group);
			computeMissingWads();
			applyOptions();
			updateAllUI();
			if (cameraSnapshot) {
				restoreCamera(cameraSnapshot);
			} else if (viewMode === 'orbit') {
				setViewMode('orbit', { fit: true });
			} else {
				const spawn = chooseSpawn(built.spawns);
				if (spawn) {
					setViewMode('fly', { spawn: spawn });
				} else {
					setViewMode('orbit', { fit: true });
				}
			}
			// 立即绘制一帧，避免某些环境（例如后台标签页/无头浏览器）延迟首帧
			renderer.render(scene, camera);
			if (debugMode) {
				updateDebugStatus();
			}
			refs.emptyState.classList.add('hidden');
			const texStats = texManager.stats;
			if (texStats.missing > 0) {
				showToast('已载入 ' + entry.name + '，有 ' + texStats.missing + ' 个纹理缺失（可添加 WAD）。', 'warn', 5000);
			} else {
				showToast('已载入 ' + entry.name + ' · ' + bsp.faces.length + ' 面 · ' +
					bsp.entities.length + ' 实体', 'success');
			}
		} catch (err) {
			if (pendingBuilt) {
				pendingBuilt.dispose();
				pendingBuilt = null;
			}
			if (pendingTexManager) {
				pendingTexManager.dispose();
				pendingTexManager = null;
			}
			if (seq === loadSeq) {
				console.error(err);
				showToast('载入失败：' + (err && err.message ? err.message : String(err)), 'error', 8000);
				if (!current) {
					refs.emptyState.classList.remove('hidden');
				}
			}
		} finally {
			endLoading();
		}
	}

	// ---------- WAD ----------

	// addWadFiles 添加 WAD 文件
	async function addWadFiles(files) {
		const list = files.filter(function (file) {
			return util.isWadFile(file);
		});
		let added = 0;
		let duplicates = 0;
		const errors = [];
		for (let i = 0; i < list.length; i++) {
			if (i % 2 === 0) {
				await util.nextFrame();
			}
			setLoading('读取 WAD ' + (i + 1) + ' / ' + list.length + '：' + list[i].name,
				list.length > 0 ? (i / list.length) * 100 : 100);
			const result = await wadManager.addFile(list[i]);
			if (result.ok) {
				if (result.duplicate) {
					duplicates++;
				} else {
					added++;
				}
			} else {
				errors.push(list[i].name + '：' + (result.error && result.error.message ? result.error.message : '未知错误'));
			}
		}
		renderWadUI();
		return { added: added, duplicates: duplicates, errors: errors, total: list.length };
	}

	// reloadCurrentMap 重载当前地图（保留相机）
	async function reloadCurrentMap() {
		if (!current) {
			return;
		}
		await loadMap(current.entry, { preserveCamera: true });
	}

	// handleWadPicker 处理“添加 WAD”选择
	async function handleWadPicker(files) {
		if (!files || !files.length) {
			return;
		}
		beginLoading('读取 WAD…');
		try {
			const result = await addWadFiles(files);
			if (result.errors.length) {
				showToast('部分 WAD 读取失败：' + result.errors[0], 'error', 7000);
			}
			if (result.added > 0) {
				if (current) {
					showToast('已载入 ' + result.added + ' 个 WAD，正在刷新纹理…', 'info');
					await reloadCurrentMap();
				} else {
					showToast('已载入 ' + result.added + ' 个 WAD', 'success');
				}
			} else if (result.total > 0) {
				showToast('未新增 WAD（可能已载入过）', 'warn');
			}
			updateAllUI();
		} finally {
			endLoading();
		}
	}

	// ---------- 文件列表处理 ----------

	// handleFileList 处理一批文件
	async function handleFileList(fileList, opts) {
		const localOptions = opts || {};
		const files = Array.from(fileList || []);
		const bsps = files.filter(function (file) {
			return util.isBspFile(file);
		});
		bsps.sort(function (a, b) {
			return util.naturalCompare(filePathOf(a), filePathOf(b));
		});
		const wads = files.filter(function (file) {
			return util.isWadFile(file);
		});
		if (!bsps.length && !wads.length) {
			showToast('没有找到 .bsp 或 .wad 文件。', 'warn');
			return;
		}
		beginLoading('扫描文件…');
		try {
			let wadResult = null;
			if (wads.length) {
				wadResult = await addWadFiles(wads);
			}
			const addResult = addMapFiles(bsps);
			let target = null;
			if (localOptions.mode === 'explicit') {
				target = addResult.entries[0] || null;
			} else if (localOptions.mode === 'drop' && bsps.length === 1) {
				target = addResult.entries[0] || null;
			} else if (!current && addResult.entries.length) {
				target = addResult.entries[0];
			}
			if (target) {
				await loadMap(target);
			} else if (wadResult && wadResult.added > 0 && current) {
				showToast('WAD 已载入，正在刷新当前地图纹理…', 'info');
				await reloadCurrentMap();
			}
			updateAllUI();
			const errorText = wadResult && wadResult.errors.length ? '；' + wadResult.errors[0] : '';
			if (!target && addResult.added > 0) {
				showToast('已添加 ' + addResult.added + ' 张地图，从左侧选择要预览的地图。' + errorText, 'info', 5000);
			} else if (!target && wadResult && wadResult.added > 0 && !current) {
				showToast('已载入 ' + wadResult.added + ' 个 WAD。' + errorText, 'success');
			} else if (!target && wadResult && wadResult.total > 0 && wadResult.added === 0) {
				showToast('WAD 已在列表中。' + errorText, 'info');
			}
		} finally {
			endLoading();
		}
	}

	// ---------- 拖放 ----------

	// hasFileDrag 判断拖拽是否包含文件
	function hasFileDrag(event) {
		const types = event.dataTransfer && event.dataTransfer.types;
		if (!types) {
			return false;
		}
		for (let i = 0; i < types.length; i++) {
			if (types[i] === 'Files') {
				return true;
			}
		}
		return false;
	}

	// fileFromEntry 读取 FileSystemFileEntry
	function fileFromEntry(entry) {
		return new Promise(function (resolve, reject) {
			entry.file(resolve, reject);
		});
	}

	// walkEntries 递归读取拖入目录
	async function walkEntries(entries, out) {
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			if (out.length > 6000) {
				return;
			}
			if (entry.isFile) {
				try {
					const file = await fileFromEntry(entry);
					if (util.isBspFile(file) || util.isWadFile(file)) {
						filePaths.set(file, entry.fullPath || file.name);
						out.push(file);
					}
				} catch (err) {
					// 忽略单个文件错误
				}
			} else if (entry.isDirectory) {
				try {
					const reader = entry.createReader();
					while (true) {
						const batch = await new Promise(function (resolve, reject) {
							reader.readEntries(resolve, reject);
						});
						if (!batch.length) {
							break;
						}
						await walkEntries(batch, out);
						if (out.length > 6000) {
							return;
						}
					}
				} catch (err) {
					// 忽略个别目录错误
				}
			}
		}
	}

	// collectDroppedFiles 收集拖入的 BSP/WAD 文件
	async function collectDroppedFiles(dataTransfer) {
		const out = [];
		const items = dataTransfer.items;
		let usedEntries = false;
		if (items && items.length) {
			const entries = [];
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (item.kind !== 'file' || typeof item.webkitGetAsEntry !== 'function') {
					continue;
				}
				const entry = item.webkitGetAsEntry();
				if (entry) {
					entries.push(entry);
				}
			}
			if (entries.length) {
				usedEntries = true;
				await walkEntries(entries, out);
			}
		}
		if (!usedEntries) {
			const files = Array.from(dataTransfer.files || []);
			for (let i = 0; i < files.length; i++) {
				const file = files[i];
				if (util.isBspFile(file) || util.isWadFile(file)) {
					out.push(file);
				}
			}
		}
		return out;
	}

	let dragDepth = 0;

	window.addEventListener('dragenter', function (event) {
		if (!hasFileDrag(event)) {
			return;
		}
		event.preventDefault();
		dragDepth++;
		refs.dropOverlay.classList.remove('hidden');
	});

	window.addEventListener('dragover', function (event) {
		if (!hasFileDrag(event)) {
			return;
		}
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
	});

	window.addEventListener('dragleave', function (event) {
		if (!hasFileDrag(event)) {
			return;
		}
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) {
			refs.dropOverlay.classList.add('hidden');
		}
	});

	window.addEventListener('drop', async function (event) {
		if (!hasFileDrag(event)) {
			return;
		}
		event.preventDefault();
		dragDepth = 0;
		refs.dropOverlay.classList.add('hidden');
		beginLoading('扫描拖入的文件…');
		try {
			const files = await collectDroppedFiles(event.dataTransfer);
			if (!files.length) {
				showToast('拖入的内容里没有 .bsp 或 .wad 文件。', 'warn');
				return;
			}
			await handleFileList(files, { mode: 'drop' });
		} catch (err) {
			console.error(err);
			showToast('读取拖入内容失败：' + (err && err.message ? err.message : String(err)), 'error', 7000);
		} finally {
			endLoading();
		}
	});

	// ---------- 事件绑定 ----------

	refs.btnOpenFiles.addEventListener('click', function () {
		refs.filePicker.click();
	});
	refs.btnOpenFolder.addEventListener('click', function () {
		refs.dirPicker.click();
	});
	refs.btnEmptyFiles.addEventListener('click', function () {
		refs.filePicker.click();
	});
	refs.btnEmptyFolder.addEventListener('click', function () {
		refs.dirPicker.click();
	});
	refs.btnAddWad.addEventListener('click', function () {
		refs.wadPicker.click();
	});
	refs.btnFit.addEventListener('click', resetView);

	refs.filePicker.addEventListener('change', async function () {
		const files = Array.from(refs.filePicker.files || []);
		refs.filePicker.value = '';
		if (files.length) {
			await handleFileList(files, { mode: 'explicit' });
		}
	});
	refs.dirPicker.addEventListener('change', async function () {
		const files = Array.from(refs.dirPicker.files || []);
		refs.dirPicker.value = '';
		if (files.length) {
			showToast('扫描到 ' + files.length + ' 个文件…', 'info');
			await handleFileList(files, { mode: 'folder' });
		}
	});
	refs.wadPicker.addEventListener('change', async function () {
		const files = Array.from(refs.wadPicker.files || []);
		refs.wadPicker.value = '';
		if (files.length) {
			await handleWadPicker(files);
		}
	});

	refs.mapSearch.addEventListener('input', renderMapList);

	refs.mapList.addEventListener('click', function (event) {
		const button = event.target.closest('.map-item');
		if (!button) {
			return;
		}
		const entry = maps.get(button.dataset.key);
		if (entry) {
			loadMap(entry);
		}
	});

	refs.entitySearch.addEventListener('input', function () {
		entityQuery = refs.entitySearch.value;
		if (entityRenderTimer) {
			clearTimeout(entityRenderTimer);
		}
		entityRenderTimer = window.setTimeout(function () {
			entityRenderTimer = 0;
			renderEntityList();
		}, 120);
	});

	refs.entityList.addEventListener('click', function (event) {
		const button = event.target.closest('button[data-entity-index]');
		if (!button) {
			return;
		}
		const index = Number(button.dataset.entityIndex);
		if (Number.isInteger(index)) {
			jumpToEntity(index);
		}
	});

	refs.mapInfo.addEventListener('click', async function (event) {
		const button = event.target.closest('[data-action]');
		if (!button) {
			return;
		}
		const action = button.dataset.action;
		if (action === 'add-wad') {
			refs.wadPicker.click();
		} else if (action === 'reload' && current) {
			await reloadCurrentMap();
			showToast('已重新载入地图。', 'info');
		} else if (action === 'jump-spawn' && current) {
			const spawn = chooseSpawn(current.built.spawns);
			if (spawn) {
				setViewMode('fly', { spawn: spawn });
			} else {
				showToast('这张地图没有出生点。', 'warn');
			}
		} else if (action === 'fit-view') {
			if (current) {
				setViewMode('orbit', { fit: true });
			}
		}
	});

	refs.warnBar.addEventListener('click', function (event) {
		const button = event.target.closest('[data-action="add-wad"]');
		if (button) {
			refs.wadPicker.click();
		}
	});

	const tabButtons = document.querySelectorAll('.tab');
	for (let i = 0; i < tabButtons.length; i++) {
		tabButtons[i].addEventListener('click', function () {
			const tab = tabButtons[i].dataset.tab;
			for (let j = 0; j < tabButtons.length; j++) {
				tabButtons[j].classList.toggle('active', tabButtons[j] === tabButtons[i]);
			}
			const panels = document.querySelectorAll('.tab-panel');
			for (let j = 0; j < panels.length; j++) {
				panels[j].classList.toggle('active', panels[j].id === 'tab-' + tab);
			}
		});
	}

	const viewButtons = refs.viewSwitch.querySelectorAll('button');
	for (let i = 0; i < viewButtons.length; i++) {
		viewButtons[i].addEventListener('click', function () {
			const mode = viewButtons[i].dataset.view;
			if (mode === 'orbit') {
				if (current) {
					setViewMode('orbit', { fit: true });
				} else {
					activateControlsView('orbit');
				}
			} else {
				if (current) {
					const spawn = chooseSpawn(current.built.spawns);
					if (spawn) {
						setViewMode('fly', { spawn: spawn });
					} else {
						setViewMode('fly');
					}
				} else {
					activateControlsView('fly');
				}
			}
		});
	}

	renderer.domElement.addEventListener('dblclick', function () {
		if (viewMode === 'orbit') {
			setViewMode('fly');
		}
	});

	window.addEventListener('keydown', function (event) {
		const tag = event.target && event.target.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
			return;
		}
		if (event.code === 'KeyR') {
			event.preventDefault();
			resetView();
		}
	});

	// autoLoadFromUrl 支持通过 URL 参数从本地服务器载入（例如 ?map=maps/de_dust2.bsp&wad=cstrike/wads/cs_dust.wad）
	async function autoLoadFromUrl() {
		const params = new URLSearchParams(window.location.search);
		const mapParam = params.get('map');
		if (!mapParam) {
			return;
		}
		const wadParams = params.getAll('wad');
		const wadUrls = [];
		for (let i = 0; i < wadParams.length; i++) {
			const parts = wadParams[i].split(',');
			for (let j = 0; j < parts.length; j++) {
				const value = parts[j].trim();
				if (value) {
					wadUrls.push(value);
				}
			}
		}
		beginLoading('从 URL 载入地图…');
		try {
			const mapResponse = await fetch(mapParam);
			if (!mapResponse.ok) {
				throw new Error('地图下载失败：HTTP ' + mapResponse.status);
			}
			const mapBuffer = await mapResponse.arrayBuffer();
			const mapName = urlFileName(mapParam, 'map.bsp');
			const files = [new File([mapBuffer], mapName)];
			const wadErrors = [];
			for (let i = 0; i < wadUrls.length; i++) {
				setLoading('下载 WAD ' + (i + 1) + ' / ' + wadUrls.length + '…', (i / wadUrls.length) * 100);
				try {
					const response = await fetch(wadUrls[i]);
					if (!response.ok) {
						throw new Error('HTTP ' + response.status);
					}
					const buffer = await response.arrayBuffer();
					files.push(new File([buffer], urlFileName(wadUrls[i], 'resource.wad')));
				} catch (wadErr) {
					wadErrors.push(wadUrls[i] + '（' + (wadErr && wadErr.message ? wadErr.message : '下载失败') + '）');
				}
			}
			await handleFileList(files, { mode: 'explicit' });
			if (wadErrors.length) {
				showToast('部分 WAD 下载失败：' + wadErrors[0] + (wadErrors.length > 1 ? ' 等' : ''), 'error', 8000);
			}
		} catch (err) {
			console.error(err);
			showToast('URL 载入失败：' + (err && err.message ? err.message : String(err)) +
				'。file:// 打开时请改用按钮选择文件。', 'error', 9000);
		} finally {
			endLoading();
		}
	}

	// urlFileName 从 URL 中提取文件名
	function urlFileName(url, fallback) {
		try {
			const parsed = new URL(url, window.location.href);
			const name = decodeURIComponent(parsed.pathname.split('/').pop() || '');
			return name || fallback;
		} catch (err) {
			return fallback;
		}
	}

	// 初始界面
	renderWadUI();
	renderMapList();
	updateTopBar();
	updateHint();
	updateStatus();
	window.setTimeout(autoLoadFromUrl, 0);
})();
