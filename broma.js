/* Broma: la primera vez que se toca un boton aparece una "publicidad".
   La X se escapa de esquina con un sonido de impacto; al 4to toque sale el video
   "que feo llora" y despues una X gigante "Ahora sí mi amor" que cierra todo.
   Despues no vuelve a salir en ese telefono. */
(() => {
  const FLAG = 'selascan-anuncio-visto-4';
  if (localStorage.getItem(FLAG)) return;

  const css = `
  #ad-ov{position:fixed;inset:0;z-index:99999;background:#000;display:flex;flex-direction:column;align-items:center;justify-content:center}
  #ad-ov .ad-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;padding:calc(env(safe-area-inset-top) + 10px) 12px 10px;font:600 12px system-ui,sans-serif;color:#fff}
  #ad-ov .ad-tag{background:#fbbc04;color:#000;padding:2px 6px;border-radius:3px}
  #ad-ov .ad-x{position:absolute;z-index:3;width:40px;height:40px;border-radius:50%;border:0;background:rgba(255,255,255,.22);color:#fff;font:600 14px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;transition:top .12s,left .12s,right .12s,bottom .12s}
  #ad-ov .ad-x:disabled{opacity:.8}
  #ad-ov .c0{top:calc(env(safe-area-inset-top) + 8px);right:12px;left:auto;bottom:auto}
  #ad-ov .c1{bottom:calc(env(safe-area-inset-bottom) + 44px);left:12px;top:auto;right:auto}
  #ad-ov .c2{top:calc(env(safe-area-inset-top) + 44px);left:12px;right:auto;bottom:auto}
  #ad-ov .c3{bottom:calc(env(safe-area-inset-bottom) + 44px);right:12px;left:auto;top:auto}
  #ad-ov video{width:100%;max-height:80vh;background:#000}
  #ad-ov .ad-foot{position:absolute;bottom:calc(env(safe-area-inset-bottom) + 14px);color:#aaa;font:12px system-ui,sans-serif}
  #ad-ov .shake{animation:adshake .25s}
  @keyframes adshake{0%,100%{transform:translate(0)}25%{transform:translate(-6px,3px)}50%{transform:translate(5px,-4px)}75%{transform:translate(-3px,-2px)}}
  #ad-ov .ad-fin{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:#000}
  #ad-ov .ad-bigx{width:min(70vw,320px);height:min(70vw,320px);border-radius:50%;border:0;background:#e53935;color:#fff;font:900 min(45vw,200px)/1 system-ui,sans-serif;box-shadow:0 0 40px rgba(229,57,53,.7);animation:adpop .35s ease-out}
  #ad-ov .ad-txt{color:#fff;font:800 28px system-ui,sans-serif;text-align:center}
  @keyframes adpop{from{transform:scale(0)}to{transform:scale(1)}}`;

  function mostrar() {
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const ov = document.createElement('div'); ov.id = 'ad-ov';
    ov.innerHTML = `<div class="ad-top"><span><span class="ad-tag">Anuncio</span> · 1 de 1</span></div>
      <button class="ad-x c0" disabled>5</button>
      <video class="ad-main" src="anuncio.mp4" autoplay playsinline loop></video>
      <div class="ad-foot">Sigue usando SelaSCAN gratis gracias a nuestros patrocinadores</div>`;
    document.body.appendChild(ov);
    const v = ov.querySelector('video'); v.muted = false; v.volume = 1;
    v.play().catch(() => { v.muted = true; v.play(); });

    const golpe = new Audio('impacto.mp3'); golpe.preload = 'auto';
    const llora = document.createElement('video');
    llora.src = 'llora5.mp4'; llora.preload = 'auto'; llora.playsInline = true;

    const x = ov.querySelector('.ad-x');
    let n = 5;
    const t = setInterval(() => {
      if (--n > 0) { x.textContent = n; return; }
      clearInterval(t); x.disabled = false; x.textContent = '✕';
    }, 1000);

    let toques = 0;
    x.addEventListener('click', () => {
      toques++;
      golpe.currentTime = 0; golpe.play().catch(() => {});
      ov.classList.remove('shake'); void ov.offsetWidth; ov.classList.add('shake');
      if (toques < 4) { x.className = 'ad-x c' + toques; return; }
      // 4to toque: video del que llora
      x.remove();
      v.pause(); v.replaceWith(llora);
      llora.muted = false; llora.volume = 1;
      llora.play().catch(() => { llora.muted = true; llora.play(); });
      llora.addEventListener('ended', final, { once: true });
    });

    function final() {
      const fin = document.createElement('div'); fin.className = 'ad-fin';
      fin.innerHTML = `<button class="ad-bigx">✕</button><div class="ad-txt">Ahora sí mi amor ❤️</div>`;
      ov.appendChild(fin);
      fin.querySelector('.ad-bigx').addEventListener('click', () => {
        localStorage.setItem(FLAG, '1');
        llora.pause(); ov.remove(); st.remove();
      });
    }
  }

  document.addEventListener('click', e => {
    if (localStorage.getItem(FLAG) || document.getElementById('ad-ov')) return;
    const b = e.target.closest('button, label, a, [role="button"]');
    if (!b) return;
    e.preventDefault(); e.stopImmediatePropagation();
    mostrar();
  }, true);
})();
