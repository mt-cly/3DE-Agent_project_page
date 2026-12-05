/* ==========================================================================
   3DE-Agent Project Page — Interactive WebGL 3D Gaussian Splatting Viewer
   Loads compact .splat scenes lazily from Hugging Face Hub on demand.
   ========================================================================== */

const HF_SPLAT_BASE = 'https://huggingface.co/datasets/mutou0308/3DE-Agent_splats/resolve/main/';

let libPromise = null;
let manifestPromise = null;
let viewer = null;
let activeId = null;
let loadToken = 0;

function loadLibs() {
  if (!libPromise) {
    libPromise = Promise.all([
      import('https://esm.sh/three@0.169.0'),
      import('https://esm.sh/@mkkellogg/gaussian-splats-3d@0.4.7?deps=three@0.169.0'),
    ]).then(([THREE, GaussianSplats3D]) => ({ THREE, GaussianSplats3D }));
  }
  return libPromise;
}

function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('assets/splats_manifest.json?v=2')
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

async function disposeViewer() {
  const container = document.getElementById('stage3DCanvas');
  if (viewer) {
    try {
      await viewer.dispose();
    } catch (_) {
      // Ignore disposal errors when switching rapidly
    }
    viewer = null;
  }
  if (container) container.innerHTML = '';
}

async function loadScene(sceneId) {
  const myToken = ++loadToken;
  activeId = sceneId;
  const wrap = document.getElementById('stage3DWrap');
  const container = document.getElementById('stage3DCanvas');
  if (!wrap || !container) return;

  setLoading(true, 'Initializing 3DGS engine…');
  await disposeViewer();
  if (myToken !== loadToken) return;

  try {
    const [{ GaussianSplats3D }, manifest] = await Promise.all([loadLibs(), loadManifest()]);
    if (myToken !== loadToken) return;

    const meta = manifest[sceneId] || {
      position: [0, 0, 3],
      lookAt: [0, 0, 0],
      up: [0, -1, 0],
    };

    const url = `${HF_SPLAT_BASE}${encodeURIComponent(sceneId)}.splat?v=2`;
    setLoading(true, 'Loading 3D Gaussians… 0%');

    viewer = new GaussianSplats3D.Viewer({
      rootElement: container,
      cameraUp: meta.up,
      initialCameraPosition: meta.position,
      initialCameraLookAt: meta.lookAt,
      sharedMemoryForWorkers: false,
      gpuAcceleratedSort: false,
      antialiased: true,
      dynamicScene: false,
      selfDrivenMode: true,
      useBuiltInControls: true,
      sceneRevealMode: GaussianSplats3D.SceneRevealMode.Gradual,
      logLevel: GaussianSplats3D.LogLevel.None,
    });

    await viewer.addSplatScene(url, {
      format: GaussianSplats3D.SceneFormat.Splat,
      splatAlphaRemovalThreshold: 1,
      showLoadingUI: false,
      progressiveLoad: false,
      onProgress: (percent) => {
        if (myToken === loadToken) {
          const pct = Math.min(100, Math.max(0, Math.round(percent || 0)));
          setLoading(true, pct < 100 ? `Loading 3D Gaussians… ${pct}%` : 'Preparing WebGL splats…');
        }
      },
    });

    if (myToken !== loadToken) {
      await disposeViewer();
      return;
    }

    viewer.start();
    setLoading(false);
  } catch (err) {
    if (myToken !== loadToken) return;
    console.error('[3DE-Agent 3DGS Viewer]', err);
    setLoading(true, 'Failed to load 3D Gaussian. Please retry or check network.');
  }
}

async function resetCamera() {
  if (!viewer || !activeId) return;
  const manifest = await loadManifest();
  const meta = manifest[activeId];
  if (!meta || !viewer.camera || !viewer.controls) return;
  viewer.camera.up.set(meta.up[0], meta.up[1], meta.up[2]);
  viewer.camera.position.set(meta.position[0], meta.position[1], meta.position[2]);
  viewer.controls.target.set(meta.lookAt[0], meta.lookAt[1], meta.lookAt[2]);
  viewer.controls.update();
}

async function hide() {
  loadToken += 1;
  setLoading(false);
  await disposeViewer();
}

document.getElementById('stage3DReset')?.addEventListener('click', () => {
  resetCamera();
});

window.SplatStage = {
  load: loadScene,
  resetCamera,
  hide,
};
