/* Broma: la primera vez que se toca un boton aparece una "publicidad".
   Al cerrarla se abre YouTube con la cancion. Despues no vuelve a salir en ese telefono. */
(() => {
  const FLAG = 'selascan-anuncio-visto-2';
  const VIDEO = 'gUDvcLBYARw';
  if (localStorage.getItem(FLAG)) return;

  const css = `
  #ad-ov{position:fixed;inset:0;z-index:99999;background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center}
  #ad-ov .ad-top{position:absolute;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:center;padding:calc(env(safe-area-inset-top) + 10px) 12px 10px;font:600 12px system-ui,sans-serif;color:#fff}
  #ad-ov .ad-tag{background:#fbbc04;color:#000;padding:2px 6px;border-radius:3px}
  #ad-ov .ad-x{width:36px;height:36px;border-radius:50%;border:0;background:rgba(255,255,255,.18);color:#fff;font:600 13px system-ui,sans-serif;display:flex;align-items:center;justify-content:center}
  #ad-ov .ad-x:disabled{opacity:.8}
  #ad-ov video{width:100%;max-height:80vh;background:#000}
  #ad-ov .ad-foot{position:absolute;bottom:calc(env(safe-area-inset-bottom) + 14px);color:#aaa;font:12px system-ui,sans-serif}`;

  function mostrar() {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const ov = document.createElement('div'); ov.id = 'ad-ov';
    ov.innerHTML = `<div class="ad-top"><span><span class="ad-tag">Anuncio</span> · 1 de 1</span><button class="ad-x" disabled>5</button></div>
      <video src="anuncio.mp4" autoplay playsinline loop></video>
      <div class="ad-foot">Sigue usando SelaSCAN gratis gracias a nuestros patrocinadores</div>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video'); v.muted = false; v.volume = 1;
    v.play().catch(() => { v.muted = true; v.play(); });
    const x = ov.querySelector('.ad-x');
    let n = 5;
    const t = setInterval(() => {
      if (--n > 0) { x.textContent = n; return; }
      clearInterval(t); x.disabled = false; x.textContent = '✕';
    }, 1000);
    x.addEventListener('click', () => {
      localStorage.setItem(FLAG, '1');
      v.pause(); ov.remove(); st.remove();
      window.open('https://www.youtube.com/watch?v=' + VIDEO, '_blank');
    });
  }

  document.addEventListener('click', e => {
    if (localStorage.getItem(FLAG) || document.getElementById('ad-ov')) return;
    const b = e.target.closest('button, label, a, [role="button"]');
    if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    mostrar();
  }, true);
})();

