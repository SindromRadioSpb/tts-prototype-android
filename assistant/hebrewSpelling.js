'use strict';
// The spelling without vowel marks (ktiv male) of a vocalised word, as people write it: דִּבַּרְתִּי → דיברתי.
// Checked for the forms this site teaches, see tests/hebrewSpelling.test.js. It is not a general converter.
const VOWEL=/[\u05b1-\u05bb\u05c7]/,MARKS=/[\u0591-\u05bd\u05bf-\u05c7]/g;
const split=w=>(w.normalize('NFD').match(/[א-ת][\u0591-\u05bd\u05bf-\u05c7]*|[^א-ת]/g)||[]).map(x=>({c:x[0],m:x.slice(1)}));
const has=(x,mark)=>!!x&&x.m.includes(mark);
const DAGESH='\u05bc',HIRIK='\u05b4',TSERE='\u05b5',HOLAM='\u05b9',QUBUTS='\u05bb';
// Common words the rules below do not cover, with the letters in front of them.
const KNOWN={'עַכְשָׁו':'עכשיו','שֵׁנָה':'שינה','מִשָּׁם':'משם','מִמֶּנּוּ':'ממנו','מִמֶּנִּי':'ממני','מִמְּךָ':'ממך','מִמֵּךְ':'ממך','מִמֶּנָּה':'ממנה','בַּיִת':'בית','בַּיְתָה':'ביתה','הָיְתָה':'הייתה','מַיִם':'מים',
  // Prepositions: the closing «ай» is written with two yods, the letter מ in front of a word gets none.
  'עָלַי':'עליי','אֵלַי':'אליי','לְפָנַי':'לפניי','אַחֲרַי':'אחריי','בִּלְעָדַי':'בלעדיי','סְפָרַי':'ספריי','מִכֶּם':'מכם','מִכֶּן':'מכן','מִתַּחַת':'מתחת','מֵאֲחוֹרֵי':'מאחורי','מִמִּי':'ממי','מִמִּשְׂרָד':'ממשרד','מִשְּׁמוֹנֶה':'משמונה',
  'רוּסְיָה':'רוסיה','מֵרוּסְיָה':'מרוסיה','מֵאֵילַת':'מאילת','מֵאוֹדֶסָה':'מאודסה','יְרוּשָׁלַיִם':'ירושלים','ירוּשָׁלַיִם':'ירושלים','לַיְלָה':'לילה','לַּיְלָה':'לילה','דֹּאַר':'דואר','לֵהָנוֹת':'ליהנות','מִפְּנֵי':'מפני','מִכֵּיוָן':'מכיוון','קַיִץ':'קיץ','קַּיִץ':'קיץ','טֶלֶוִיזְיָה':'טלוויזיה','טֶּלֶוִיזְיָה':'טלוויזיה','תָּכְנִית':'תוכנית','חָכְמָה':'חוכמה','אָמְנָם':'אומנם','קָרְבָּן':'קורבן','אָזְנַיִם':'אוזניים','עַיִן':'עין','הָחְלַט':'הוחלט','צָּהֳרַיִם':'צוהריים','מֵאוֹת':'מאות','הַיִּדּוּעַ':'היידוע','אַמְבַּטְיָה':'אמבטיה','סִיֹּמֶת':'סיומת','חֳדָשִׁים':'חודשים','חָדְשַׁיִם':'חודשיים','צָהֳרַיִם':'צוהריים','מַּיִם':'מים','תֹּאַר':'תואר','כִּסְאוֹת':'כיסאות','מִדַּי':'מדי','הִנֵּה':'הנה',
  'מִסָּבִיב':'מסביב','מִיָּמִין':'מימין','מִשְּׂמֹאל':'משמאל','מִזֶּה':'מזה','מִצַּד':'מצד','מִסֻּכָּר':'מסוכר','מִתֵּשַׁע':'מתשע','מֵאֵיפֹה':'מאיפה','מֵאַיִן':'מאין','מִלְּרַע':'מלרע','מִלְּעֵיל':'מלעיל','יַחַד':'יחד','מְיֻחָד':'מיוחד','חָדְשֵׁי':'חודשי','גָּדְלִי':'גודלי','אָכְלִי':'אוכלי','צָרְכֵי':'צורכי','זַיִת':'זית','בְּעָיָה':'בעיה','מִרְיָם':'מרים','לֹא':'לא','שֵּׁרוּת':'שירות','תֵּבַת':'תיבת','תֵּבוֹת':'תיבות','מָחֳרָתַיִם':'מוחרתיים','תֵאָבוֹן':'תיאבון','תֵּאָבוֹן':'תיאבון','יִשְׂרָאֵל':'ישראל','מִדֵּי':'מדי','בַיִת':'בית','יֶלֶד':'ילד','שֵׁרוּתִים':'שירותים','שֵּׁרוּתִים':'שירותים','דָּוִד':'דוד','דָוִד':'דוד','יָפוֹ':'יפו','מֵאֲשֶׁר':'מאשר','מִמַּה':'ממה','מִתֵּל':'מתל','מִכֻּלָּם':'מכולם','מִכֻּלָּן':'מכולן','מִשְּׁעָתַיִם':'משעתיים','מִשָּׁעָה':'משעה','מִדָּן':'מדן','מִדָּנָה':'מדנה','מֵהַיָּם':'מהים','מִיִּשְׂרָאֵל':'מישראל'};
const BASE=new Map(Object.entries(KNOWN).map(([k,v])=>[k.normalize('NFD'),v]));
// שֶׁ, כְּשֶׁ, וְשֶׁ are glued to a word that keeps its own spelling: כשהגעתי, שלא.
const JOINED=/^(?:ו\u05b0)?(?:כ\u05b0\u05bc?)?ש\u05b6\u05bc?\u05c1(?=[א-ת])/;
function word(w){
  const glued=w.normalize('NFD').match(JOINED)?.[0];
  if(glued)return glued.replace(MARKS,'')+word(w.normalize('NFD').slice(glued.length).replace(/^([א-ת][\u05b0-\u05bb\u05c7]*)\u05bc/,'$1'));
  const parts=w.normalize('NFD').match(/[א-ת][\u05b0-\u05c7]*|[^]/g)||[],end=parts.findIndex(x=>!/[א-ת]/.test(x)),stop=end<0?parts.length:end;
  for(const n of [0,1,2]){
    const front=parts.slice(0,n).join('').replace(MARKS,''),hit=BASE.get(parts.slice(n,stop).join(''));
    if(hit&&/^[הבלכושמ]*$/.test(front))return front+hit+parts.slice(stop).join('');
  }
  const a=split(w),letter=x=>x&&/[א-ת]/.test(x.c);
  const mater=a.map((x,i)=>x.c==='ו'&&(has(x,HOLAM)&&!VOWEL.test(a[i-1]?.m||'')&&i>0&&!has(a[i-1],'\u05b0')
    ||has(x,DAGESH)&&!VOWEL.test(x.m)&&!has(x,'\u05b0')&&i>0&&!VOWEL.test(a[i-1].m)&&!has(a[i-1],'\u05b0')));
  let out='';
  const plain=a.map(x=>x.c).join('');
  // The verb "to be" keeps one yod where the general rule would double it: היה, הייתי, אהיה.
  const being=/^[ושל]*[אתינ]?הי(ה|ו|י|ית[יםן]?|ינו|ות)$/.test(plain);
  // The article and ל, ב, כ before a word with י: הילדים, לים.
  const joined=i=>a[i].c==='י'&&(i===1&&a[0].c==='ו'||/^ו?[הלבכש]$/.test(a.slice(0,i).map(x=>x.c).join(''))&&(a[i-1].c==='ש'?has(a[i-1],'\u05b6'):/[\u05b7\u05b8]/.test(a[i-1].m)));
  // אֵרֵד, תֵּרֵד: the vowel of a future prefix is not written, unlike that of בֵּרֵךְ.
  const descend=/^[אתינ]רד[יו]?$/.test(plain);
  const nearby=/^ליד(י|ך|ו|ה|נו|כ[םן]|[םן])?$/.test(plain); // לְיַד, לְיָדוֹ
  // Nifal before a guttural or ר: להירדם, ייעלם, תיראה. The «I» form has no yod: ארדם.
  const at=a[0]?.c==='ל'&&has(a[0],'\u05b0')?1:0;
  const lengthened=/[היתנ]/.test(a[at]?.c||'')&&(!at||a[at].c==='ה')&&has(a[at],TSERE)&&/[אהחער]/.test(a[at+1]?.c||'')&&has(a[at+1],'\u05b8')&&letter(a[at+2]);
  a.forEach((x,i)=>{
    const next=a[i+1],before=a[i-1];
    const consonant=(x.c==='ו'&&!mater[i]&&(x.m||letter(next)))||(x.c==='י'&&x.m.length>0);
    const beside=before&&mater[i-1]||next&&mater[i+1]; // טיול, קיוו
    out+=x.c;
    if(consonant&&!being&&!nearby&&!(x.c==='י'&&has(before,QUBUTS))&&!(i>0&&joined(i))&&!(x.c==='י'&&next?.c==='י'&&!next.m)&&i>0&&letter(next)&&!beside&&!out.endsWith(x.c+x.c))out+=x.c;
    if(!letter(next))return;
    if(lengthened&&i===at){out+='י';return;}
    const agid=i===0&&x.c==='ה'&&has(next,DAGESH)&&/[\u05b4\u05b7]/.test(next.m); // הגיד, הגעתי
    if(has(x,HIRIK)&&!agid&&next.c!=='י'&&(has(next,DAGESH)||VOWEL.test(next.m)||mater[i+2]&&!has(next,'\u05b0')))out+='י';
    // בֵּרֵךְ, תֵּאֵר: the lengthened vowel of piel is still written with a yod.
    if(i===0&&!descend&&x.c!=='ה'&&has(x,TSERE)&&/[רא]/.test(next.c)&&(has(next,TSERE)||has(next,'\u05b7')||has(next,'\u05b0')||has(next,'\u05b2')||mater[i+2])&&a.length>2)out+='י';
    if(has(x,QUBUTS)||has(x,HOLAM)&&!mater[i]&&next.c!=='ו'&&!(next.c==='ה'&&!letter(a[i+2]))&&(next.c!=='א'||!letter(a[i+2])&&i>0)&&x.c!=='ו')out+='ו';
  });
  return out.replace(MARKS,'');
}
const full=s=>String(s).split(/(\s+|־)/).map(w=>/[א-ת][\u05b0-\u05c7]/.test(w)?word(w):w).join('');
module.exports={full};
