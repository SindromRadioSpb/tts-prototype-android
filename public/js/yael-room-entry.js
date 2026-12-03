'use strict';
(() => {
  const link = document.getElementById('roomYaelBeta');
  const entry = document.getElementById('roomYaelEntry');
  if (!link || !entry) return;
  const labels = {
    ru:'Подготовка к YAEL · бета',
    en:'YAEL preparation · beta',
    he:'הכנה ליע״ל · בטא'
  };
  const label = () => {link.textContent=labels[document.documentElement.lang.split('-')[0]]||labels.ru;};
  label();
  new MutationObserver(label).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  fetch('/api/yael/availability',{credentials:'same-origin',cache:'no-store'})
    .then(res=>res.ok?res.json():null)
    .then(value=>{if(value?.available===true)entry.hidden=false;})
    .catch(()=>{});
})();
