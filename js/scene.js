/*
 * 将解析后的 BSP 转换为 three.js 场景：
 *   - 面按纹理合并，减少 draw call
 *   - 光照直接采样 GoldSrc lightmap，写入顶点色
 *   - 大面自适应细分，避免顶点色丢失光照细节
 *   - 支持天空、液体、刷子实体、出生点标记与区域框
 */
(function (global) {
	'use strict';

	const util = (global.CSV && global.CSV.util) || (typeof require === 'function' ? require('./util.js') : null);

	if (!util) {
		throw new Error('scene.js 需要 util.js');
	}

	const THREE = global.THREE;

	const MAX_SUBDIVIDE_EDGE = 56;
	const MAX_SUBDIVIDE_DEPTH = 5;
	const MAX_LIGHTMAP_LUXELS = 3000000;

	const SKIP_TEXTURES = new Set([
		'aaatrigger',
		'bevel',
		'clip',
		'hint',
		'hintskip',
		'null',
		'origin',
		'playerclip',
		'monsterclip',
		'skip',
		'trigger',
		'occluder',
		'areaportal',
		'nodraw',
	]);

	const LIQUID_TINTS = {
		water: { color: 0x9fd4ee, opacity: 0.42 },
		slime: { color: 0x9bd06a, opacity: 0.55 },
		lava: { color: 0xff8a4a, opacity: 0.72 },
	};

	const SPAWN_STYLES = {
		info_player_start: { color: 0x5cf08a, label: '玩家起点' },
		info_player_deathmatch: { color: 0xf2c744, label: '死亡竞赛起点' },
		info_player_terrorist: { color: 0xff6a4d, label: 'T 出生点' },
		info_player_counterterrorist: { color: 0x4fa8ff, label: 'CT 出生点' },
		info_player_vip: { color: 0xb68cff, label: 'VIP 起点' },
	};

	const ZONE_STYLES = {
		func_bomb_target: { color: 0xff5a3c, label: '炸弹区' },
		func_hostage_rescue: { color: 0x6ee07a, label: '人质救援区' },
		func_buyzone: { color: 0x5aa9ff, label: '购买区' },
	};

	const INVISIBLE_BRUSH_CLASSES = new Set([
		'func_buyzone',
		'func_bomb_target',
		'func_hostage_rescue',
		'func_occluder',
		'func_areaportal',
		'func_areaportalwindow',
		'func_friction',
		'func_vehicleclip',
	]);

	// isSkippedTexture 判断纹理是否属于不可见工具纹理
	function isSkippedTexture(name) {
		const lower = String(name || '').toLowerCase();
		if (SKIP_TEXTURES.has(lower)) {
			return true;
		}
		if (lower.indexOf('trigger') === 0) {
			return true;
		}
		return false;
	}

	// liquidKind 判断液体类型
	function liquidKind(name) {
		const lower = String(name || '').toLowerCase();
		if (lower.indexOf('lava') >= 0) {
			return 'lava';
		}
		if (lower.indexOf('slime') >= 0) {
			return 'slime';
		}
		return 'water';
	}

	// looksLikeLiquid 判断是否液体纹理
	function looksLikeLiquid(name) {
		const lower = String(name || '').toLowerCase();
		return lower.charAt(0) === '!' || lower.charAt(0) === '*' ||
			lower.indexOf('water') === 0 || lower.indexOf('laser') === 0 ||
			lower.indexOf('slime') === 0 || lower.indexOf('lava') === 0;
	}

	// looksLikeSky 判断是否天空纹理
	function looksLikeSky(name) {
		return String(name || '').toLowerCase().indexOf('sky') === 0;
	}

	// looksLikeLuma 判断纹理是否按全亮处理
	function looksLikeLuma(name) {
		const lower = String(name || '').toLowerCase();
		if (lower.charAt(0) === '~') {
			return true;
		}
		if (lower.charAt(0) === '+' && lower.indexOf('~') >= 0) {
			return true;
		}
		return false;
	}

	// isInvisibleBrushClass 判断刷子实体是否完全不可见
	function isInvisibleBrushClass(classname) {
		const cls = String(classname || '').toLowerCase();
		return cls.indexOf('trigger') === 0 || INVISIBLE_BRUSH_CLASSES.has(cls);
	}

	// isInvisibleByRenderMode 判断透明渲染模式下 alpha 为 0，或带 EF_NODRAW 的实体
	function isInvisibleByRenderMode(entity) {
		if (!entity) {
			return false;
		}
		const effects = parseInt(entity.effects || '0', 10);
		if (Number.isFinite(effects) && (effects & 128) !== 0) {
			return true;
		}
		const mode = parseInt(entity.rendermode || '0', 10);
		const amount = entity.renderamt === undefined ? 255 : parseInt(entity.renderamt, 10);
		if (!Number.isFinite(mode) || !Number.isFinite(amount)) {
			return false;
		}
		return (mode === 1 || mode === 2 || mode === 3 || mode === 5) && amount <= 0;
	}

	// classifyFace 根据纹理名与 texinfo flags 分类
	function classifyFace(name, flags) {
		if (isSkippedTexture(name)) {
			return { kind: 'skip' };
		}
		if (looksLikeSky(name)) {
			return { kind: 'sky' };
		}
		if (looksLikeLiquid(name)) {
			return { kind: 'liquid', liquid: liquidKind(name) };
		}
		return { kind: 'normal', special: (flags & 1) !== 0 };
	}

	// collectUsedTextureIndices 收集会被实际渲染的纹理索引
	function collectUsedTextureIndices(bsp) {
		const result = new Set();
		for (let m = 0; m < bsp.models.length; m++) {
			const model = bsp.models[m];
			const first = Math.max(0, model.firstface | 0);
			const last = Math.min(bsp.faces.length, first + Math.max(0, model.numfaces | 0));
			for (let f = first; f < last; f++) {
				const face = bsp.faces[f];
				const texinfo = bsp.texinfos[face.texinfo];
				if (!texinfo || texinfo.miptex < 0) {
					continue;
				}
				const textureInfo = bsp.textures[texinfo.miptex];
				const name = textureInfo && textureInfo.name ? textureInfo.name : 'miptex_' + texinfo.miptex;
				const cls = classifyFace(name, texinfo.flags);
				if (cls.kind === 'normal' || cls.kind === 'liquid') {
					result.add(texinfo.miptex);
				}
			}
		}
		return result;
	}

	// createEntityTransform 由实体 origin / angles 创建变换
	function createEntityTransform(entity) {
		if (!entity) {
			return null;
		}
		const origin = util.parseVector(entity.origin, [0, 0, 0]);
		const angles = util.parseAngles(entity.angles);
		if (origin[0] === 0 && origin[1] === 0 && origin[2] === 0 &&
			angles[0] === 0 && angles[1] === 0 && angles[2] === 0) {
			return null;
		}
		const pitch = (angles[0] * Math.PI) / 180;
		const yaw = (angles[1] * Math.PI) / 180;
		const roll = (angles[2] * Math.PI) / 180;
		const sp = Math.sin(pitch);
		const cp = Math.cos(pitch);
		const sy = Math.sin(yaw);
		const cy = Math.cos(yaw);
		const sr = Math.sin(roll);
		const cr = Math.cos(roll);
		return {
			ox: origin[0],
			oy: origin[1],
			oz: origin[2],
			m00: cp * cy,
			m01: cp * sy,
			m02: -sp,
			m10: sr * sp * cy - cr * sy,
			m11: sr * sp * sy + cr * cy,
			m12: sr * cp,
			m20: cr * sp * cy + sr * sy,
			m21: cr * sp * sy - sr * cy,
			m22: cr * cp,
		};
	}

	// transformPoint 使用实体变换计算世界坐标
	function transformPoint(transform, x, y, z, out) {
		const target = out || [0, 0, 0];
		if (!transform) {
			target[0] = x;
			target[1] = y;
			target[2] = z;
			return target;
		}
		target[0] = transform.m00 * x + transform.m10 * y + transform.m20 * z + transform.ox;
		target[1] = transform.m01 * x + transform.m11 * y + transform.m21 * z + transform.oy;
		target[2] = transform.m02 * x + transform.m12 * y + transform.m22 * z + transform.oz;
		return target;
	}

	// makeMarkerTexture 生成圆形出生点标记贴图
	function makeMarkerTexture() {
		const size = 64;
		const canvas = document.createElement('canvas');
		canvas.width = size;
		canvas.height = size;
		const context = canvas.getContext('2d');
		const gradient = context.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
		gradient.addColorStop(0, 'rgba(255,255,255,1)');
		gradient.addColorStop(0.45, 'rgba(255,255,255,0.95)');
		gradient.addColorStop(0.62, 'rgba(255,255,255,0.55)');
		gradient.addColorStop(1, 'rgba(255,255,255,0)');
		context.fillStyle = gradient;
		context.beginPath();
		context.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
		context.fill();
		context.strokeStyle = 'rgba(0,0,0,0.6)';
		context.lineWidth = 2;
		context.beginPath();
		context.arc(size / 2, size / 2, size / 2 - 6, 0, Math.PI * 2);
		context.stroke();
		const texture = new THREE.CanvasTexture(canvas);
		texture.colorSpace = THREE.SRGBColorSpace;
		texture.needsUpdate = true;
		return texture;
	}

	// buildGeometry 创建 BufferGeometry
	function buildGeometry(positions, colors, uvs) {
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
		geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
		if (uvs) {
			geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
		}
		geometry.computeBoundingSphere();
		return geometry;
	}

	// buildMapScene 构建地图场景
	function buildMapScene(bsp, textureManager, options) {
		const opts = options || {};
		const group = new THREE.Group();
		group.name = 'cs-bsp-map';

		const groups = new Map();
		const materials = [];
		const normalMaterials = [];
		const ceilingMeshes = [];
		const markerTexture = makeMarkerTexture();
		const markerGroup = new THREE.Group();
		markerGroup.name = 'spawn-markers';
		markerGroup.visible = opts.markers !== false;
		const zonesGroup = new THREE.Group();
		zonesGroup.name = 'trigger-zones';
		zonesGroup.visible = !!opts.zones;
		const spawns = [];
		const zoneRecords = [];
		const stats = {
			facesRendered: 0,
			facesSkipped: 0,
			skyFaces: 0,
			liquidFaces: 0,
			ceilingFaces: 0,
			lightmappedFaces: 0,
			triangles: 0,
			vertices: 0,
			brushModelsRendered: 0,
			textureGroups: 0,
		};
		const boundsMin = [Infinity, Infinity, Infinity];
		const boundsMax = [-Infinity, -Infinity, -Infinity];
		let hasBounds = false;

		// getGroup 获取或创建合并分组
		function getGroup(kind, mipIndex, name, liquid) {
			const key = kind + '|' + mipIndex + '|' + (liquid || '');
			let entry = groups.get(key);
			if (!entry) {
				entry = {
					kind: kind,
					mipIndex: mipIndex,
					name: name,
					liquid: liquid || '',
					pos: [],
					col: [],
					uv: [],
					cpos: [],
					ccol: [],
					cuv: [],
				};
				groups.set(key, entry);
			}
			return entry;
		}

		// makeLightInfo 计算面的 lightmap 尺寸与偏移
		function makeLightInfo(face, verts) {
			if (!bsp.lighting || bsp.lighting.length === 0) {
				return null;
			}
			if (face.lightofs < 0 || face.styles[0] === 255) {
				return null;
			}
			let minS = Infinity;
			let maxS = -Infinity;
			let minT = Infinity;
			let maxT = -Infinity;
			for (let i = 0; i < verts.length; i++) {
				const vertex = verts[i];
				if (vertex.s < minS) {
					minS = vertex.s;
				}
				if (vertex.s > maxS) {
					maxS = vertex.s;
				}
				if (vertex.t < minT) {
					minT = vertex.t;
				}
				if (vertex.t > maxT) {
					maxT = vertex.t;
				}
			}
			if (!Number.isFinite(minS) || !Number.isFinite(minT)) {
				return null;
			}
			const bminS = Math.floor(minS / 16);
			const bmaxS = Math.ceil(maxS / 16);
			const bminT = Math.floor(minT / 16);
			const bmaxT = Math.ceil(maxT / 16);
			const width = bmaxS - bminS + 1;
			const height = bmaxT - bminT + 1;
			if (width <= 0 || height <= 0 || width * height > MAX_LIGHTMAP_LUXELS) {
				return null;
			}
			const size = width * height * 3;
			if (face.lightofs + size > bsp.lighting.length) {
				return null;
			}
			return {
				bminS: bminS,
				bminT: bminT,
				width: width,
				height: height,
				ofs: face.lightofs,
			};
		}

		// sampleLight 从 lightmap 采样颜色
		function sampleLight(light, s, t) {
			if (!light) {
				return [1, 1, 1];
			}
			let col = Math.floor(s / 16) - light.bminS;
			let row = Math.floor(t / 16) - light.bminT;
			if (col < 0) {
				col = 0;
			} else if (col >= light.width) {
				col = light.width - 1;
			}
			if (row < 0) {
				row = 0;
			} else if (row >= light.height) {
				row = light.height - 1;
			}
			const index = light.ofs + (row * light.width + col) * 3;
			return [
				bsp.lighting[index] / 255,
				bsp.lighting[index + 1] / 255,
				bsp.lighting[index + 2] / 255,
			];
		}

		// updateBounds 记录渲染范围（BSP 坐标）
		function updateBounds(x, y, z) {
			if (x < boundsMin[0]) {
				boundsMin[0] = x;
			}
			if (y < boundsMin[1]) {
				boundsMin[1] = y;
			}
			if (z < boundsMin[2]) {
				boundsMin[2] = z;
			}
			if (x > boundsMax[0]) {
				boundsMax[0] = x;
			}
			if (y > boundsMax[1]) {
				boundsMax[1] = y;
			}
			if (z > boundsMax[2]) {
				boundsMax[2] = z;
			}
			hasBounds = true;
		}

		// emitTriangle 把三角形写入分组
		function emitTriangle(entry, isCeiling, a, b, c, transform, texWidth, texHeight, affectsBounds) {
			const ux = b.x - a.x;
			const uy = b.y - a.y;
			const uz = b.z - a.z;
			const vx = c.x - a.x;
			const vy = c.y - a.y;
			const vz = c.z - a.z;
			const cx = uy * vz - uz * vy;
			const cy = uz * vx - ux * vz;
			const cz = ux * vy - uy * vx;
			if (cx * cx + cy * cy + cz * cz < 1e-7) {
				return;
			}
			const targetPos = isCeiling ? entry.cpos : entry.pos;
			const targetCol = isCeiling ? entry.ccol : entry.col;
			const targetUv = isCeiling ? entry.cuv : entry.uv;
			const triangle = [a, b, c];
			const world = [0, 0, 0];
			for (let i = 0; i < 3; i++) {
				const vertex = triangle[i];
				transformPoint(transform, vertex.x, vertex.y, vertex.z, world);
				targetPos.push(world[0], world[2], -world[1]);
				targetCol.push(vertex.r, vertex.g, vertex.b);
				targetUv.push(vertex.s / texWidth, vertex.t / texHeight);
				if (affectsBounds) {
					updateBounds(world[0], world[1], world[2]);
				}
			}
			stats.triangles++;
			stats.vertices += 3;
		}

		// addTriangle 自适应细分并输出
		function addTriangle(entry, isCeiling, a, b, c, depth, light, colorFn, transform, texWidth, texHeight, maxDepth, affectsBounds) {
			if (depth < maxDepth) {
				const abx = b.x - a.x;
				const aby = b.y - a.y;
				const abz = b.z - a.z;
				const bcx = c.x - b.x;
				const bcy = c.y - b.y;
				const bcz = c.z - b.z;
				const cax = a.x - c.x;
				const cay = a.y - c.y;
				const caz = a.z - c.z;
				const ab = abx * abx + aby * aby + abz * abz;
				const bc = bcx * bcx + bcy * bcy + bcz * bcz;
				const ca = cax * cax + cay * cay + caz * caz;
				const longest = Math.max(ab, bc, ca);
				if (longest > MAX_SUBDIVIDE_EDGE * MAX_SUBDIVIDE_EDGE) {
					const abm = makeMidpoint(a, b, light, colorFn);
					const bcm = makeMidpoint(b, c, light, colorFn);
					const cam = makeMidpoint(c, a, light, colorFn);
					addTriangle(entry, isCeiling, a, abm, cam, depth + 1, light, colorFn, transform, texWidth, texHeight, maxDepth, affectsBounds);
					addTriangle(entry, isCeiling, abm, b, bcm, depth + 1, light, colorFn, transform, texWidth, texHeight, maxDepth, affectsBounds);
					addTriangle(entry, isCeiling, cam, bcm, c, depth + 1, light, colorFn, transform, texWidth, texHeight, maxDepth, affectsBounds);
					addTriangle(entry, isCeiling, abm, bcm, cam, depth + 1, light, colorFn, transform, texWidth, texHeight, maxDepth, affectsBounds);
					return;
				}
			}
			emitTriangle(entry, isCeiling, a, b, c, transform, texWidth, texHeight, affectsBounds);
		}

		// makeMidpoint 计算三角形边中点，并重新采样光照
		function makeMidpoint(a, b, light, colorFn) {
			const s = (a.s + b.s) / 2;
			const t = (a.t + b.t) / 2;
			const color = colorFn(s, t);
			return {
				x: (a.x + b.x) / 2,
				y: (a.y + b.y) / 2,
				z: (a.z + b.z) / 2,
				s: s,
				t: t,
				r: color[0],
				g: color[1],
				b: color[2],
			};
		}

		// addFace 处理单个面
		function addFace(face, transform) {
			if (!face || face.numedges < 3) {
				stats.facesSkipped++;
				return;
			}
			const texinfo = bsp.texinfos[face.texinfo];
			if (!texinfo) {
				stats.facesSkipped++;
				return;
			}
			const mipIndex = texinfo.miptex;
			if (mipIndex < 0) {
				stats.facesSkipped++;
				return;
			}
			const textureInfo = bsp.textures[mipIndex] || null;
			const name = textureInfo && textureInfo.name ? textureInfo.name : 'miptex_' + mipIndex;
			const cls = classifyFace(name, texinfo.flags);
			if (cls.kind === 'skip') {
				stats.facesSkipped++;
				return;
			}
			const texEntry = textureManager.get(mipIndex);
			const texWidth = texEntry && texEntry.width > 0 ? texEntry.width :
				(textureInfo && textureInfo.width > 0 ? textureInfo.width : 64);
			const texHeight = texEntry && texEntry.height > 0 ? texEntry.height :
				(textureInfo && textureInfo.height > 0 ? textureInfo.height : 64);

			const indices = bsp.getFaceVertexIndices(face);
			if (indices.length < 3) {
				stats.facesSkipped++;
				return;
			}
			const verts = [];
			const position = [0, 0, 0];
			for (let i = 0; i < indices.length; i++) {
				bsp.readVertex(indices[i], position);
				const s = position[0] * texinfo.s[0] + position[1] * texinfo.s[1] + position[2] * texinfo.s[2] + texinfo.s[3];
				const t = position[0] * texinfo.t[0] + position[1] * texinfo.t[1] + position[2] * texinfo.t[2] + texinfo.t[3];
				verts.push({
					x: position[0],
					y: position[1],
					z: position[2],
					s: s,
					t: t,
					r: 1,
					g: 1,
					b: 1,
				});
			}

			let light = null;
			if (cls.kind === 'normal' && !cls.special && !looksLikeLuma(name)) {
				light = makeLightInfo(face, verts);
			}
			const colorFn = light ? function (s, t) {
				return sampleLight(light, s, t);
			} : function () {
				return [1, 1, 1];
			};
			for (let i = 0; i < verts.length; i++) {
				const color = colorFn(verts[i].s, verts[i].t);
				verts[i].r = color[0];
				verts[i].g = color[1];
				verts[i].b = color[2];
			}

			let entry;
			if (cls.kind === 'sky') {
				entry = getGroup('sky', -1, name, '');
			} else if (cls.kind === 'liquid') {
				entry = getGroup('liquid', mipIndex, name, cls.liquid);
			} else {
				entry = getGroup('normal', mipIndex, name, '');
			}

			const normal = bsp.getFaceNormal(face, [0, 0, 1]);
			const isCeiling = cls.kind === 'normal' && normal[2] < -0.6;
			if (isCeiling) {
				stats.ceilingFaces++;
			}
			if (light) {
				stats.lightmappedFaces++;
			}

			const maxDepth = light ? MAX_SUBDIVIDE_DEPTH : 0;
			const affectsBounds = cls.kind !== 'sky';
			const first = verts[0];
			for (let i = 1; i + 1 < verts.length; i++) {
				addTriangle(
					entry,
					isCeiling,
					first,
					verts[i],
					verts[i + 1],
					0,
					light,
					colorFn,
					transform,
					texWidth,
					texHeight,
					maxDepth,
					affectsBounds
				);
			}
			stats.facesRendered++;
			if (cls.kind === 'sky') {
				stats.skyFaces++;
			} else if (cls.kind === 'liquid') {
				stats.liquidFaces++;
			}
		}

		// addModelFaces 添加模型所有面
		function addModelFaces(modelIndex, transform) {
			const model = bsp.models[modelIndex];
			if (!model) {
				return false;
			}
			const first = Math.max(0, model.firstface | 0);
			const last = Math.min(bsp.faces.length, first + Math.max(0, model.numfaces | 0));
			if (last <= first) {
				return false;
			}
			for (let i = first; i < last; i++) {
				addFace(bsp.faces[i], transform);
			}
			return true;
		}

		// 世界模型
		if (bsp.models.length > 0) {
			addModelFaces(0, null);
		}

		// 刷子实体与标记
		for (let i = 0; i < bsp.entities.length; i++) {
			const entity = bsp.entities[i];
			const cls = entity._class;

			if (SPAWN_STYLES[cls]) {
				const style = SPAWN_STYLES[cls];
				const origin = util.parseVector(entity.origin, [0, 0, 0]);
				const angles = util.parseAngles(entity.angles);
				const eyeBsp = [origin[0], origin[1], origin[2] + 28];
				const eyeThree = util.bspToThree(eyeBsp[0], eyeBsp[1], eyeBsp[2]);
				spawns.push({
					index: i,
					classname: entity.classname,
					classLower: cls,
					label: style.label,
					color: style.color,
					origin: origin,
					angles: angles,
					eyeBsp: eyeBsp,
					position: eyeThree,
				});
				continue;
			}

			const zoneStyle = ZONE_STYLES[cls];
			const modelIndex = util.parseModelIndex(entity.model);
			if (zoneStyle) {
				if (modelIndex > 0 && modelIndex < bsp.models.length) {
					const model = bsp.models[modelIndex];
					const origin = util.parseVector(entity.origin, [0, 0, 0]);
					const angles = util.parseAngles(entity.angles);
					const transform = createEntityTransform(entity);
					const corners = [];
					for (let c = 0; c < 8; c++) {
						const x = (c & 1) ? model.maxs[0] : model.mins[0];
						const y = (c & 2) ? model.maxs[1] : model.mins[1];
						const z = (c & 4) ? model.maxs[2] : model.mins[2];
						const world = transformPoint(transform, x, y, z, [0, 0, 0]);
						corners.push(new THREE.Vector3(world[0], world[2], -world[1]));
					}
					const box = new THREE.Box3().setFromPoints(corners);
					const helper = new THREE.Box3Helper(box, new THREE.Color(zoneStyle.color));
					helper.name = 'zone-' + cls;
					helper.material.transparent = true;
					helper.material.opacity = 0.85;
					zonesGroup.add(helper);
					zoneRecords.push({
						index: i,
						classname: entity.classname,
						classLower: cls,
						label: zoneStyle.label,
						box: box,
						origin: origin,
						angles: angles,
					});
				}
				continue;
			}

			if (modelIndex > 0 && modelIndex < bsp.models.length) {
				if (isInvisibleBrushClass(cls) || isInvisibleByRenderMode(entity)) {
					continue;
				}
				const transform = createEntityTransform(entity);
				if (addModelFaces(modelIndex, transform)) {
					stats.brushModelsRendered++;
				}
			}
		}

		// 创建材质与网格
		function createMaterial(entry) {
			if (entry.kind === 'sky') {
				return new THREE.MeshBasicMaterial({
					color: 0x7fb8e8,
					side: THREE.DoubleSide,
					depthWrite: true,
				});
			}
			if (entry.kind === 'liquid') {
				const tint = LIQUID_TINTS[entry.liquid] || LIQUID_TINTS.water;
				const textureEntry = textureManager.get(entry.mipIndex);
				const material = new THREE.MeshBasicMaterial({
					color: tint.color,
					map: textureEntry ? textureEntry.texture : null,
					side: THREE.DoubleSide,
					transparent: true,
					opacity: tint.opacity,
					depthWrite: false,
				});
				material.userData.isLiquid = true;
				return material;
			}
			const textureEntry = textureManager.get(entry.mipIndex);
			const material = new THREE.MeshBasicMaterial({
				color: 0xffffff,
				map: textureEntry ? textureEntry.texture : null,
				vertexColors: true,
				side: THREE.DoubleSide,
				alphaTest: textureEntry && textureEntry.masked ? 0.5 : 0,
			});
			material.userData.baseMap = textureEntry ? textureEntry.texture : null;
			material.userData.textureName = entry.name;
			normalMaterials.push(material);
			return material;
		}

		// addMesh 创建并加入网格
		function addMesh(entry, positions, colors, uvs, material, isCeiling) {
			if (!positions || positions.length < 9) {
				return null;
			}
			const geometry = buildGeometry(positions, colors, uvs);
			const mesh = new THREE.Mesh(geometry, material);
			mesh.name = (entry.kind === 'normal' ? 'surface' : entry.kind) + '-' + entry.name;
			mesh.frustumCulled = true;
			if (entry.kind === 'liquid') {
				mesh.renderOrder = 2;
			}
			group.add(mesh);
			if (isCeiling) {
				ceilingMeshes.push(mesh);
				mesh.visible = opts.showCeilings !== false;
			}
			return mesh;
		}

		groups.forEach(function (entry) {
			const material = createMaterial(entry);
			materials.push(material);
			addMesh(entry, entry.pos, entry.col, entry.uv, material, false);
			if (entry.kind === 'normal') {
				addMesh(entry, entry.cpos, entry.ccol, entry.cuv, material, true);
			}
		});
		stats.textureGroups = groups.size;

		// 出生点标记
		if (spawns.length > 0) {
			const positions = [];
			const colors = [];
			for (let i = 0; i < spawns.length; i++) {
				const spawn = spawns[i];
				positions.push(spawn.position[0], spawn.position[1], spawn.position[2]);
				const color = new THREE.Color(spawn.color);
				colors.push(color.r, color.g, color.b);
			}
			const geometry = new THREE.BufferGeometry();
			geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
			geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
			const material = new THREE.PointsMaterial({
				size: 18,
				sizeAttenuation: false,
				map: markerTexture,
				vertexColors: true,
				transparent: true,
				alphaTest: 0.02,
				depthWrite: false,
				depthTest: true,
			});
			const points = new THREE.Points(geometry, material);
			points.name = 'spawn-points';
			points.renderOrder = 10;
			markerGroup.add(points);
			materials.push(material);
		}
		group.add(markerGroup);
		group.add(zonesGroup);

		// 计算范围
		const bounds = new THREE.Box3();
		if (hasBounds) {
			const corners = [];
			for (let c = 0; c < 8; c++) {
				const x = (c & 1) ? boundsMax[0] : boundsMin[0];
				const y = (c & 2) ? boundsMax[1] : boundsMin[1];
				const z = (c & 4) ? boundsMax[2] : boundsMin[2];
				corners.push(new THREE.Vector3(x, z, -y));
			}
			bounds.setFromPoints(corners);
		} else if (bsp.models.length > 0) {
			const model = bsp.models[0];
			const corners = [];
			for (let c = 0; c < 8; c++) {
				const x = (c & 1) ? model.maxs[0] : model.mins[0];
				const y = (c & 2) ? model.maxs[1] : model.mins[1];
				const z = (c & 4) ? model.maxs[2] : model.mins[2];
				corners.push(new THREE.Vector3(x, z, -y));
			}
			bounds.setFromPoints(corners);
		}
		if (bounds.isEmpty()) {
			bounds.set(new THREE.Vector3(-256, -256, -256), new THREE.Vector3(256, 256, 256));
		}
		bounds.expandByScalar(8);

		// dispose 释放本场景创建的对象
		function dispose() {
			group.traverse(function (object) {
				if (object.geometry) {
					object.geometry.dispose();
				}
				if (object.material) {
					if (Array.isArray(object.material)) {
						for (let i = 0; i < object.material.length; i++) {
							object.material[i].dispose();
						}
					} else {
						object.material.dispose();
					}
				}
			});
			markerTexture.dispose();
			normalMaterials.length = 0;
			ceilingMeshes.length = 0;
		}

		return {
			group: group,
			bounds: bounds,
			spawns: spawns,
			zones: zoneRecords,
			stats: stats,
			materials: materials,
			normalMaterials: normalMaterials,
			ceilingMeshes: ceilingMeshes,
			markerGroup: markerGroup,
			zonesGroup: zonesGroup,
			markerTexture: markerTexture,
			dispose: dispose,
		};
	}

	const api = {
		buildMapScene: buildMapScene,
		collectUsedTextureIndices: collectUsedTextureIndices,
		classifyFace: classifyFace,
		createEntityTransform: createEntityTransform,
		transformPoint: transformPoint,
	};

	global.CSV = global.CSV || {};
	global.CSV.scene = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
