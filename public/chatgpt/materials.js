// Same requests for the public tour and for an explicitly chosen Studio item.
window.StudyRequests=(()=>{
  const lang=()=>document.documentElement.lang.split('-')[0];
  const t=(ru,en,he)=>lang()==='he'?he:lang()==='en'?en:ru;
  const actions={
    list:()=>t('Показать список','List my materials','הצגת רשימה'),
    find:()=>t('Найти по теме или автору','Find by topic or author','חיפוש לפי נושא או מחבר'),
    next:()=>t('Что изучать дальше?','What should I study next?','מה ללמוד עכשיו?'),
    card:()=>t('Карточка другого уровня','Change the level','כרטיס ברמה אחרת'),
    retell:()=>t('Пересказ','Retell','סיפור מחדש'),
    lesson:()=>t('Новый урок','New lesson','שיעור חדש')
  };
  const creates=key=>['card','retell','lesson'].includes(key);
  const names=video=>video?t('видеоуроки, включая YouTube','video lessons, including YouTube','שיעורי וידאו, כולל YouTube'):t('тексты без видео','texts without video','טקסטים ללא וידאו');
  const lookup=()=>t('Название, тема или автор','Title, topic or author','כותרת, נושא או מחבר');
  function prompt({video,task,level,query='',source=''}){
    const type=names(video);
    if(!creates(task)){
      const request=t(
        'Из раздела «Мои материалы» в Студии LinguistPro выбери только '+type+'.',
        'Check only my '+type+' in My materials in LinguistPro Studio.',
        'בדוק בחומרים האישיים שלי בסטודיו של LinguistPro רק '+type+'.');
      const goal=task==='next'?t(
        'Посоветуй один следующий материал среди незавершённых. Сравни долю знакомых слов и объясни выбор. Если оценок нет, не придумывай проценты и предложи короткий вариант.',
        'Recommend one unfinished item to study next. Compare recorded word familiarity and explain why. If unavailable, suggest a short item without guessing percentages.',
        'המלץ על חומר אחד שטרם סיימתי לפי שיעור המילים המוכרות והסבר למה. בלי נתונים הצע חומר קצר בלי להמציא אחוזים.'):
        t('Покажи первые пять названий. Я выберу материал или попрошу продолжить.','List up to five titles and let me choose one.','הצג עד חמש כותרות ובקש ממני לבחור אחת.');
      const filter=query.trim()?t('Название, тема или автор — ','Title, topic or author — ','נושא או מחבר — ')+query.trim()+'.':'';
      const help=t('Если нет доступа, дай ссылку на настройки наставника.','If access is off, give me the settings link.','אם הגישה סגורה, שלח קישור להגדרות.');
      return [request,filter,goal,help].filter(Boolean).join(' ');
    }
    const input=source.trim();
    const material=video?t('субтитрам','subtitles','כתוביות'):t('тексту','text','טקסט');
    const goal=task==='card'?t(
      'Сделай по этому материалу учебную карточку. Адаптируй иврит к уровню '+level+', добавь огласовки, перевод на русский и три выражения с примерами.',
      'Make a study card in '+level+' Hebrew. Add vowel marks, an English translation and three expressions with examples.',
      'צור כרטיס לימוד בעברית ברמת '+level+' עם ניקוד, תרגום לרוסית ושלושה ביטויים עם דוגמאות.'):
      task==='retell'?t('Перескажи содержание на иврите уровня '+level+' в пяти коротких предложениях. После каждого дай русский перевод.',
      'Retell this in five short sentences in '+level+' Hebrew with an English translation after each.',
      'ספר את התוכן מחדש בחמישה משפטים ברמת '+level+' בעברית עם תרגום לרוסית אחרי כל משפט.'):
      t('Подготовь новый урок иврита уровня '+level+' по этому материалу. Добавь словарь и три вопроса. Покажи результат и только после моего согласия сохрани как отдельный урок в LinguistPro.',
      'Prepare a new '+level+' Hebrew lesson with a glossary and three questions. Show me a preview. Save a separate LinguistPro lesson only after my approval.',
      'צור שיעור עברית ברמת '+level+' עם מילון ושלוש שאלות. הצג אותו ושמור כשיעור נפרד ב־LinguistPro רק אחרי שאאשר.');
    const scope=t('Работай по '+material+'. Исходный материал не меняй.','Use the '+material+'. Leave the original unchanged.','השתמש ב'+material+' בלי לשנות את המקור.');
    const attach=!input?t('Используй приложенный материал.','Use the attached material.','השתמש בחומר המצורף.'):'';
    return [goal,scope,attach].filter(Boolean).join(' ')+(input?'\n\n'+input:'');
  }
  function options(node,keys){
    node.replaceChildren(...keys.map(key=>new Option(actions[key](),key)));
  }
  return {t,actions,creates,names,prompt,options,lookup};
})();
