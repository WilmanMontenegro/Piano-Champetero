// js/politicas-privacidad.js — lógica para la página de políticas
import { initSiteChrome, setYearFooter, setLoaderProgress, releasePageLoader } from './common.js';

document.addEventListener('DOMContentLoaded', async () => {
  setLoaderProgress(20);
  await initSiteChrome();
  setYearFooter();
  setLoaderProgress(80);
  releasePageLoader();
});
