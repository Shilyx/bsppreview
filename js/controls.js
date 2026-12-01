/*
 * 相机控制：环绕（Orbit）与第一人称漫游（Fly）。
 */
(function (global) {
	'use strict';

	const THREE = global.THREE;

	if (!THREE) {
		throw new Error('controls.js 需要 three.js');
	}

	// OrbitControls 简单的环绕相机控制
	class OrbitControls {
		constructor(camera, domElement) {
			this.camera = camera;
			this.domElement = domElement;
			this.enabled = false;
			this.theta = 0.75;
			this.phi = 1.02;
			this.radius = 1200;
			this.target = new THREE.Vector3(0, 0, 0);
			this.minRadius = 8;
			this.maxRadius = 300000;
			this.isRotating = false;
			this.isPanning = false;
			this.lastX = 0;
			this.lastY = 0;
			this.activePointerId = -1;
			this.onPointerDown = this.onPointerDown.bind(this);
			this.onPointerMove = this.onPointerMove.bind(this);
			this.onPointerUp = this.onPointerUp.bind(this);
			this.onWheel = this.onWheel.bind(this);
			this.onContextMenu = this.onContextMenu.bind(this);
		}

		// setEnabled 启用或关闭
		setEnabled(enabled) {
			if (this.enabled === enabled) {
				return;
			}
			this.enabled = enabled;
			if (enabled) {
				this.domElement.addEventListener('pointerdown', this.onPointerDown);
				this.domElement.addEventListener('pointermove', this.onPointerMove);
				this.domElement.addEventListener('pointerup', this.onPointerUp);
				this.domElement.addEventListener('pointercancel', this.onPointerUp);
				this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
				this.domElement.addEventListener('contextmenu', this.onContextMenu);
			} else {
				this.isRotating = false;
				this.isPanning = false;
				this.domElement.removeEventListener('pointerdown', this.onPointerDown);
				this.domElement.removeEventListener('pointermove', this.onPointerMove);
				this.domElement.removeEventListener('pointerup', this.onPointerUp);
				this.domElement.removeEventListener('pointercancel', this.onPointerUp);
				this.domElement.removeEventListener('wheel', this.onWheel);
				this.domElement.removeEventListener('contextmenu', this.onContextMenu);
			}
		}

		// onContextMenu 屏蔽右键菜单
		onContextMenu(event) {
			event.preventDefault();
		}

		// onPointerDown 记录拖动起点
		onPointerDown(event) {
			if (!this.enabled) {
				return;
			}
			if (event.button !== 0 && event.button !== 2 && event.button !== 1) {
				return;
			}
			this.activePointerId = event.pointerId;
			this.isRotating = event.button === 0;
			this.isPanning = event.button === 2 || event.button === 1;
			this.lastX = event.clientX;
			this.lastY = event.clientY;
			if (this.domElement.setPointerCapture) {
				try {
					this.domElement.setPointerCapture(event.pointerId);
				} catch (err) {
					// 忽略捕获失败
				}
			}
			event.preventDefault();
		}

		// onPointerMove 旋转或平移
		onPointerMove(event) {
			if (!this.enabled || this.activePointerId !== event.pointerId) {
				return;
			}
			const dx = event.clientX - this.lastX;
			const dy = event.clientY - this.lastY;
			this.lastX = event.clientX;
			this.lastY = event.clientY;
			if (this.isRotating) {
				this.theta -= dx * 0.0055;
				this.phi -= dy * 0.0055;
				this.phi = Math.max(0.05, Math.min(Math.PI - 0.05, this.phi));
			} else if (this.isPanning) {
				const forward = new THREE.Vector3().subVectors(this.target, this.camera.position);
				if (forward.lengthSq() < 1e-6) {
					return;
				}
				forward.normalize();
				const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
				if (right.lengthSq() < 1e-6) {
					right.set(1, 0, 0);
				}
				right.normalize();
				const up = new THREE.Vector3().crossVectors(right, forward).normalize();
				const scale = this.radius * 0.0016;
				this.target.addScaledVector(right, -dx * scale);
				this.target.addScaledVector(up, dy * scale);
			}
			this.apply();
			event.preventDefault();
		}

		// onPointerUp 结束拖动
		onPointerUp(event) {
			if (this.activePointerId !== event.pointerId) {
				return;
			}
			this.activePointerId = -1;
			this.isRotating = false;
			this.isPanning = false;
		}

		// onWheel 缩放
		onWheel(event) {
			if (!this.enabled) {
				return;
			}
			event.preventDefault();
			const factor = Math.exp(event.deltaY * 0.0012);
			this.radius = Math.max(this.minRadius, Math.min(this.maxRadius, this.radius * factor));
			this.apply();
		}

		// setTarget 设置观察中心
		setTarget(target) {
			this.target.copy(target);
			this.apply();
		}

		// apply 根据球坐标更新相机
		apply() {
			const sinPhi = Math.sin(this.phi);
			const offset = new THREE.Vector3(
				sinPhi * Math.sin(this.theta),
				Math.cos(this.phi),
				sinPhi * Math.cos(this.theta)
			).multiplyScalar(this.radius);
			this.camera.position.copy(this.target).add(offset);
			this.camera.up.set(0, 1, 0);
			this.camera.lookAt(this.target);
		}

		// fitBox 让相机适应包围盒
		fitBox(box) {
			const center = new THREE.Vector3();
			const size = new THREE.Vector3();
			box.getCenter(center);
			box.getSize(size);
			const radius = Math.max(64, size.length() * 0.5);
			const vFov = (this.camera.fov * Math.PI) / 180;
			const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.1, this.camera.aspect));
			const fov = Math.min(vFov, hFov);
			const distance = radius / Math.max(0.05, Math.sin(fov / 2)) * 1.08;
			this.target.copy(center);
			this.radius = Math.max(this.minRadius, distance);
			this.theta = 0.78;
			this.phi = 1.02;
			this.apply();
		}

		// getState 获取相机状态
		getState() {
			return {
				target: [this.target.x, this.target.y, this.target.z],
				theta: this.theta,
				phi: this.phi,
				radius: this.radius,
			};
		}

		// setState 恢复相机状态
		setState(state) {
			if (!state) {
				return;
			}
			if (state.target) {
				this.target.set(state.target[0], state.target[1], state.target[2]);
			}
			if (Number.isFinite(state.theta)) {
				this.theta = state.theta;
			}
			if (Number.isFinite(state.phi)) {
				this.phi = Math.max(0.05, Math.min(Math.PI - 0.05, state.phi));
			}
			if (Number.isFinite(state.radius)) {
				this.radius = Math.max(this.minRadius, Math.min(this.maxRadius, state.radius));
			}
			this.apply();
		}

		// dispose 清理事件
		dispose() {
			this.setEnabled(false);
		}
	}

	// FlyControls 第一人称漫游
	class FlyControls {
		constructor(camera, domElement) {
			this.camera = camera;
			this.domElement = domElement;
			this.enabled = false;
			this.yaw = 0;
			this.pitch = 0;
			this.moveSpeed = 320;
			this.keys = Object.create(null);
			this.pointerLocked = false;
			this.dragging = false;
			this.dragMoved = false;
			this.dragStartX = 0;
			this.dragStartY = 0;
			this.dragLastX = 0;
			this.dragLastY = 0;
			this.onPointerLockChange = this.onPointerLockChange.bind(this);
			this.onMouseMove = this.onMouseMove.bind(this);
			this.onClick = this.onClick.bind(this);
			this.onPointerDown = this.onPointerDown.bind(this);
			this.onPointerMove = this.onPointerMove.bind(this);
			this.onPointerUp = this.onPointerUp.bind(this);
			this.onKeyDown = this.onKeyDown.bind(this);
			this.onKeyUp = this.onKeyUp.bind(this);
			this.onWheel = this.onWheel.bind(this);
			this.onContextMenu = this.onContextMenu.bind(this);
			this.onBlur = this.onBlur.bind(this);
		}

		// setEnabled 启用或关闭
		setEnabled(enabled) {
			if (this.enabled === enabled) {
				return;
			}
			this.enabled = enabled;
			if (enabled) {
				this.domElement.addEventListener('click', this.onClick);
				this.domElement.addEventListener('pointerdown', this.onPointerDown);
				this.domElement.addEventListener('pointermove', this.onPointerMove);
				this.domElement.addEventListener('pointerup', this.onPointerUp);
				this.domElement.addEventListener('pointercancel', this.onPointerUp);
				this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
				this.domElement.addEventListener('contextmenu', this.onContextMenu);
				document.addEventListener('pointerlockchange', this.onPointerLockChange);
				document.addEventListener('mousemove', this.onMouseMove);
				window.addEventListener('keydown', this.onKeyDown);
				window.addEventListener('keyup', this.onKeyUp);
				window.addEventListener('blur', this.onBlur);
				this.applyRotation();
			} else {
				this.keys = Object.create(null);
				this.domElement.removeEventListener('click', this.onClick);
				this.domElement.removeEventListener('pointerdown', this.onPointerDown);
				this.domElement.removeEventListener('pointermove', this.onPointerMove);
				this.domElement.removeEventListener('pointerup', this.onPointerUp);
				this.domElement.removeEventListener('pointercancel', this.onPointerUp);
				this.domElement.removeEventListener('wheel', this.onWheel);
				this.domElement.removeEventListener('contextmenu', this.onContextMenu);
				document.removeEventListener('pointerlockchange', this.onPointerLockChange);
				document.removeEventListener('mousemove', this.onMouseMove);
				window.removeEventListener('keydown', this.onKeyDown);
				window.removeEventListener('keyup', this.onKeyUp);
				window.removeEventListener('blur', this.onBlur);
				if (document.pointerLockElement === this.domElement) {
					document.exitPointerLock();
				}
				this.pointerLocked = false;
				this.dragging = false;
			}
		}

		// onContextMenu 屏蔽右键菜单
		onContextMenu(event) {
			event.preventDefault();
		}

		// onClick 点击画面锁定鼠标
		onClick(event) {
			if (!this.enabled) {
				return;
			}
			if (this.dragMoved) {
				this.dragMoved = false;
				return;
			}
			if (document.pointerLockElement !== this.domElement && this.domElement.requestPointerLock) {
				try {
					this.domElement.requestPointerLock();
				} catch (err) {
					// 浏览器可能拒绝
				}
			}
			if (event) {
				event.preventDefault();
			}
		}

		// onPointerDown 未锁定鼠标时允许拖动转向
		onPointerDown(event) {
			if (!this.enabled || this.pointerLocked || event.button !== 0) {
				return;
			}
			this.dragging = true;
			this.dragMoved = false;
			this.dragStartX = event.clientX;
			this.dragStartY = event.clientY;
			this.dragLastX = event.clientX;
			this.dragLastY = event.clientY;
			if (this.domElement.setPointerCapture) {
				try {
					this.domElement.setPointerCapture(event.pointerId);
				} catch (err) {
					// 忽略
				}
			}
		}

		// onPointerMove 拖动转向
		onPointerMove(event) {
			if (!this.enabled || !this.dragging || this.pointerLocked) {
				return;
			}
			const dx = event.clientX - this.dragLastX;
			const dy = event.clientY - this.dragLastY;
			this.dragLastX = event.clientX;
			this.dragLastY = event.clientY;
			if (!this.dragMoved) {
				const totalX = Math.abs(event.clientX - this.dragStartX);
				const totalY = Math.abs(event.clientY - this.dragStartY);
				if (totalX + totalY > 4) {
					this.dragMoved = true;
				}
			}
			this.yaw -= dx * 0.0025;
			this.pitch -= dy * 0.0025;
			const limit = Math.PI / 2 - 0.02;
			this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
			this.applyRotation();
		}

		// onPointerUp 结束拖动
		onPointerUp() {
			this.dragging = false;
		}

		// onPointerLockChange 更新锁定状态
		onPointerLockChange() {
			this.pointerLocked = document.pointerLockElement === this.domElement;
		}

		// onMouseMove 鼠标视角
		onMouseMove(event) {
			if (!this.enabled || !this.pointerLocked) {
				return;
			}
			this.yaw -= event.movementX * 0.0022;
			this.pitch -= event.movementY * 0.0022;
			const limit = Math.PI / 2 - 0.02;
			this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
			this.applyRotation();
		}

		// onKeyDown 记录按键
		onKeyDown(event) {
			if (!this.enabled) {
				return;
			}
			const target = event.target;
			const tag = target && target.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) {
				this.keys = Object.create(null);
				return;
			}
			const code = event.code;
			if (code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD' ||
				code === 'Space' || code === 'ControlLeft' || code === 'ControlRight' ||
				code === 'ShiftLeft' || code === 'ShiftRight' || code === 'KeyC') {
				this.keys[code] = true;
				if (code === 'Space') {
					event.preventDefault();
				}
			}
		}

		// onKeyUp 释放按键
		onKeyUp(event) {
			if (this.keys[event.code]) {
				delete this.keys[event.code];
			}
		}

		// onBlur 窗口失焦时清空按键
		onBlur() {
			this.keys = Object.create(null);
		}

		// onWheel 调整移动速度
		onWheel(event) {
			if (!this.enabled) {
				return;
			}
			event.preventDefault();
			this.moveSpeed = Math.max(40, Math.min(4000, this.moveSpeed * Math.exp(-event.deltaY * 0.001)));
		}

		// applyRotation 应用视角
		applyRotation() {
			this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
		}

		// setPose 设置位置与视角（弧度）
		setPose(position, yaw, pitch) {
			this.camera.position.set(position[0], position[1], position[2]);
			this.yaw = yaw;
			this.pitch = Math.max(-Math.PI / 2 + 0.02, Math.min(Math.PI / 2 - 0.02, pitch));
			this.applyRotation();
		}

		// setFromSpawn 根据 BSP 出生点设置相机
		setFromSpawn(spawn) {
			if (!spawn) {
				return;
			}
			const bspYaw = spawn.angles[1];
			const bspPitch = spawn.angles[0];
			const yaw = ((bspYaw - 90) * Math.PI) / 180;
			const pitch = (-bspPitch * Math.PI) / 180;
			this.setPose(spawn.position, yaw, pitch);
		}

		// update 每帧移动
		update(dt) {
			if (!this.enabled) {
				return;
			}
			const delta = Math.min(0.1, Math.max(0, dt || 0));
			let forwardAmount = 0;
			let rightAmount = 0;
			let upAmount = 0;
			if (this.keys.KeyW) {
				forwardAmount += 1;
			}
			if (this.keys.KeyS) {
				forwardAmount -= 1;
			}
			if (this.keys.KeyD) {
				rightAmount += 1;
			}
			if (this.keys.KeyA) {
				rightAmount -= 1;
			}
			if (this.keys.Space) {
				upAmount += 1;
			}
			if (this.keys.ControlLeft || this.keys.ControlRight || this.keys.KeyC) {
				upAmount -= 1;
			}
			if (forwardAmount === 0 && rightAmount === 0 && upAmount === 0) {
				return;
			}
			const speedMultiplier = (this.keys.ShiftLeft || this.keys.ShiftRight) ? 3.6 : 1;
			const forward = new THREE.Vector3();
			this.camera.getWorldDirection(forward);
			const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
			if (right.lengthSq() < 1e-6) {
				right.set(1, 0, 0);
			}
			right.normalize();
			const move = new THREE.Vector3();
			move.addScaledVector(forward, forwardAmount);
			move.addScaledVector(right, rightAmount);
			move.y += upAmount;
			if (move.lengthSq() < 1e-6) {
				return;
			}
			move.normalize();
			move.multiplyScalar(this.moveSpeed * speedMultiplier * delta);
			this.camera.position.add(move);
		}

		// getState 获取相机状态
		getState() {
			return {
				position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
				yaw: this.yaw,
				pitch: this.pitch,
			};
		}

		// setState 恢复相机状态
		setState(state) {
			if (!state || !state.position) {
				return;
			}
			this.setPose(state.position, state.yaw || 0, state.pitch || 0);
		}

		// dispose 清理事件
		dispose() {
			this.setEnabled(false);
		}
	}

	const api = {
		OrbitControls: OrbitControls,
		FlyControls: FlyControls,
	};

	global.CSV = global.CSV || {};
	global.CSV.controls = api;

	if (typeof module === 'object' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
