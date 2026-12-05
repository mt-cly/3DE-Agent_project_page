/* ==========================================================================
   3DE-Agent Project Page — Interactive WebGL2 3D Gaussian Splatting Viewer
   Uses Spark 2.x (@sparkjsdev/spark) + lossless zero-deletion .spz scenes
   streamed lazily from Hugging Face Hub on demand.
   ========================================================================== */

const HF_SPLAT_BASE = 'https://huggingface.co/datasets/mutou0308/3DE-Agent_splats/resolve/main/';

let libPromise = null;
let manifestPromise = null;
let state = null;
let activeId = null;
let loadToken = 0;
let activeAbort = null;

function loadLibs() {
  if (!libPromise) {
    libPromise = Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('@sparkjsdev/spark'),
    ]).then(([THREE, { OrbitControls }, Spark]) => ({ THREE, OrbitControls, Spark }));
  }
  return libPromise;
}

function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('assets/splats_manifest.json?v=4')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .catch(() => ({}));
  }
  return manifestPromise;
}

function setLoading(visible, text) {
  const box = document.getElementById('stage3DLoading');
  const lbl = document.getElementById('stage3DStatus');
  if (lbl && text) lbl.textContent = text;
  if (box) box.hidden = !visible;
}

async function fetchWithProgress(url, signal, onProgress) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress(100, buf.byteLength, buf.byteLength);
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (total > 0) {
      onProgress(Math.min(99, Math.round((loaded / total) * 100)), loaded, total);
    } else {
      onProgress(0, loaded, 0);
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  onProgress(100, loaded, total || loaded);
  return out;
}

function disposeViewer() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch (_) {}
    activeAbort = null;
  }
  if (state) {
    try { state.resizeObserver?.disconnect(); } catch (_) {}
    try { state.renderer?.setAnimationLoop(null); } catch (_) {}
    try { state.splatMesh?.dispose?.(); } catch (_) {}
    try { state.controls?.dispose?.(); } catch (_) {}
    try { state.renderer?.dispose?.(); } catch (_) {}
    state = null;
  }
  const container = document.getElementById('stage3DCanvas');
  if (container) container.innerHTML = '';
}

async function loadScene(sceneId) {
  const myToken = ++loadToken;
  activeId = sceneId;
  const wrap = document.getElementById('stage3DWrap');
  const container = document.getElementById('stage3DCanvas');
  if (!wrap || !container) return;

  setLoading(true, 'Initializing 3DGS engine…');
  disposeViewer();
  if (myToken !== loadToken) return;

  const abortCtrl = new AbortController();
  activeAbort = abortCtrl;

  try {
    const [{ THREE, OrbitControls, Spark }, manifest] = await Promise.all([
      loadLibs(),
      loadManifest(),
    ]);
    if (myToken !== loadToken) return;

    const meta = manifest[sceneId] || {
      position: [0, 0, 3],
      lookAt: [0, 0, 0],
      up: [0, -1, 0],
    };

    const url = `${HF_SPLAT_BASE}${encodeURIComponent(sceneId)}.spz?v=6`;
    setLoading(true, 'Downloading full 3D Gaussians… 0%');

    const fileBytes = await fetchWithProgress(url, abortCtrl.signal, (pct, loaded, total) => {
      if (myToken !== loadToken) return;
      if (total > 0) {
        const mbL = (loaded / 1048576).toFixed(1);
        const mbT = (total / 1048576).toFixed(1);
        setLoading(
          true,
          pct < 100
            ? `Downloading full 3D Gaussians… ${pct}% (${mbL} / ${mbT} MB)`
            : 'Decoding & uploading to WebGL2…'
        );
      } else {
        const mbL = (loaded / 1048576).toFixed(1);
        setLoading(true, `Downloading full 3D Gaussians… ${mbL} MB`);
      }
    });
    if (myToken !== loadToken) return;

    const width = Math.max(1, container.clientWidth || wrap.clientWidth || 960);
    const height = Math.max(1, container.clientHeight || wrap.clientHeight || 540);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f19);

    const camera = new THREE.PerspectiveCamera(50, width / height, 0.05, 500);
    camera.up.set(meta.up[0], meta.up[1], meta.up[2]);
    camera.position.set(meta.position[0], meta.position[1], meta.position[2]);

    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.target.set(meta.lookAt[0], meta.lookAt[1], meta.lookAt[2]);
    controls.update();

    // Match standard 3DGS (diff-gaussian-rasterization): +0.3 cov2d dilation without Mip-Splatting alpha attenuation
    const spark = new Spark.SparkRenderer({
      renderer,
      preBlurAmount: 0.3,
      blurAmount: 0.0,
      minAlpha: 0.0001,
    });
    scene.add(spark);

    const splatMesh = new Spark.SplatMesh({
      fileBytes,
      fileType: Spark.SplatFileType.SPZ,
    });
    scene.add(splatMesh);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(1, container.clientWidth || 1);
      const h = Math.max(1, container.clientHeight || 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    resizeObserver.observe(container);

    state = { scene, camera, renderer, controls, spark, splatMesh, resizeObserver };

    await splatMesh.initialized;
    if (myToken !== loadToken) {
      disposeViewer();
      return;
    }

    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    setLoading(false);
  } catch (err) {
    if (err?.name === 'AbortError' || myToken !== loadToken) return;
    console.error('[3DE-Agent 3DGS Viewer]', err);
    setLoading(true, 'Failed to load 3D Gaussian. Please retry or check network.');
  }
}

async function resetCamera() {
  if (!state || !activeId) return;
  const manifest = await loadManifest();
  const meta = manifest[activeId];
  if (!meta) return;
  state.camera.up.set(meta.up[0], meta.up[1], meta.up[2]);
  state.camera.position.set(meta.position[0], meta.position[1], meta.position[2]);
  state.controls.target.set(meta.lookAt[0], meta.lookAt[1], meta.lookAt[2]);
  state.controls.update();
}

function hide() {
  loadToken += 1;
  setLoading(false);
  disposeViewer();
}

document.getElementById('stage3DReset')?.addEventListener('click', () => {
  resetCamera();
});

window.SplatStage = {
  load: loadScene,
  resetCamera,
  hide,
};
