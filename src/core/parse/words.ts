/** Sprachwissen für locate(). Alle Einträge klein geschrieben. */
const set = (s: string): ReadonlySet<string> => new Set(s.trim().split(/\s+/));

/** Ortsnamen, die fast immer das gewöhnliche Wort meinen: nur mit Kreis, Land oder Namenszusatz ein Treffer. */
export const HARD_WORDS = set(`
  acht alpen anger appel au bach balge berge besitz bias binnen bitz blender boden bogen born brand brechen breit bruch brunnen brücken buch bult busch
  castell damm date delta dill egg ehr eiche eichen einig elend enger erden ernst fahren fell feucht filz finne fisch floß forst forest furth gallus gare
  gehren gering glatten gleichen golden graben grande grube hafen hahn halbe haste hausen heiden heere herold hit hof holz holzen horn hub hude hütten igel
  insel isen kalk kalt kirchen kloster kogel kommen kopp kork kotzen kuchen kuhlen kummer lachen lage lahn lanz lauf lauter lehre leuna lich lieblos lind
  linda linden linse list loose lug lust made man mandel mantel many mark marke mary mauer mauern meine metro mission mitte mobile moos most motten much
  müssen nack nagel nahe natal nebel neuland nice normal ode of ohne orange osten otter over owen paradies paradise park pech perl plate platten pohl poll
  pracht puls quelle queens rain reading reden reden regen reich reut ried riede rohr rose rot rust saal sale saline salz same sand sande sandy scheer
  schleife schlier schott schuld schutz schwall schwarz seelen seifen selters senden senst sinn sitter sonnen sorge spalt spay speicher spring springe staats
  stapel stein steinen stelle stern strong tanne tann tauer temple ten trotz ulmen union van viereck vista waren wald wehr weida weiler weiten
  welle wellen welt wenden werder westen wiesen winden winkel wissen wolken worth zeil zell ziel zoo zwinge zons hope star victory young
`);

/** Echte Städte, deren Name auch ein Wort ist: nur nach „in“, „Stadt“, „Polizei“ u. Ä. ein Treffer. */
export const WORDS = set(`
  bad baden bar bath bend bergen brest brück brühl buchen bühl buer cali celle essen gießen goes gotha hagen haar halle hama hamm hameln herne horb hürth
  kehl kempten laar landau lauda leer lens leimen lohne lünen marl melle minden moers norden nauen olpe peine perm plauen rath rheine rheinau rottweil singen
  siegen soest spay split stade stuhr sur tours unna varel verden verl wangen wedel weiden weil werl werne witten worms zug zeitz schwerte schwelm wesel
`);

/** Städte, die zugleich Vor- oder Nachnamen sind */
export const NAME_LIKE = set(`
  adler allen austin bender bello carson castro charlotte chelsea david davis douglas engels eugene florence gary george georgia hagen hamilton
  houston jackson jordan kent lincoln logan lourdes madison martin medina milan milton nancy nelson orlando paris rosario rubio santiago santos sofia
  stanley sydney taylor toyota valencia victoria virginia warren washington wayne wellington carolina chad kirov dali
`);

export const FIRST_NAMES = set(`
  alexander alexandra alice andrea andreas andrew andy angela anna annalena anne anton antonio armin astrid barbara ben benjamin bernd bernhard björn boris
  bärbel carla carlos carsten chris christian christina christine christoph claudia daniel daniela david dennis dieter dirk donald dorothee elena
  elisabeth elon emmanuel erik eva felix florian frank franz frauke friedrich fritz gerd gerhard günther hans harald heike heinrich heinz helmut henrik
  herbert hubertus ilse ingo jack james jan jana jens jessica jim joachim joe johann johannes john jonas jörg josef joseph julia julian jürgen kai karin karl
  karsten katharina katja katrin keir kevin klaus konstantin lars lena leon linda lisa lothar louis ludwig lukas manfred manuela marc marcel marco marcus
  maria marie mario marion mark markus martin martina matthias max maximilian michael michaela mike monika moritz nadine nancy nicole nils nina norbert olaf
  oliver otto patrick paul paula peter petra philipp rainer ralf ralph reinhard renate robert roland rolf ronald rudolf sabine sahra sandra sara sarah
  sebastian sigmar simon sonja stefan stefanie steffen stephan susanne sven svenja theo thomas thorsten tim tina tino tobias tom torsten udo ulf ulrich ursula
  ute uwe vera verena volker walter werner wilhelm willi willy wolfgang wolfram yvonne whitney
`);

/** Wörter, nach denen ein Name eine Person oder einen Verein bezeichnet */
export const PERSON_OR_CLUB = set(`
  herr herrn frau dr prof kanzler bundeskanzler minister ministerin außenminister innenminister finanzminister verteidigungsminister präsident präsidentin
  premier premierminister trainer richter sprecher sprecherin chef chefin general mr mrs ms sir president senator secretary coach judge
  fc sc sv tsv tsg vfb vfl fsv borussia bayern eintracht hertha union real inter atlético atletico athletic ac as rb werder fortuna arminia alemannia
  auf hansa holstein dynamo energie sparta paris-sg hsv
`);

/** Nach einer Form wie „Berliner“ oder „Hamburg“ ist damit kein Ort des Geschehens gemeint. */
export const NOT_A_SCENE =
  /(?:straße|strasse|str|platz|allee|chaussee|damm|ring|weg|landstraße|zeitung|nachrichten|abendblatt|merkur|morgenpost|rundschau|allgemeine|kurier|anzeiger|tageblatt|tagblatt|tagesspiegel|zeit|times|post|herald|tribune|journal|abkommen|abkommens|konvention|konventionen|vertrag|vertrags|verträge|erklärung|protokoll|prozess|republik|kongress|würstchen|wurst|schnitzel|pfannkuchen|sprotten|marzipan|melange|modell|schule|philharmoniker|symphoniker|regierung|koalition|politik|school|hilton|bank|börse|index|sv|fc|sc)$/iu;

/** „auf Sylt“ ist eine Ortsangabe, „auf Kiel“ nicht */
export const ISLANDS = set('sylt föhr amrum rügen usedom fehmarn pellworm helgoland norderney borkum juist langeoog hiddensee poel wangerooge spiekeroog baltrum');

/** Formen auf -er, die eigenständige Wörter oder Nachnamen sind */
export const NOT_ADJECTIVE = set('sieger berger hager bader hofer worte weimer wagner linder leder alter lager ander norder bremser hammer');

/** Unregelmäßige Formen: „Münchner“ → München */
export const CITY_ADJECTIVES: Readonly<Record<string, string>> = {
  münchner: 'münchen', dresdner: 'dresden', hannoveraner: 'hannover', hannoversche: 'hannover', hannoverschen: 'hannover', hannoverscher: 'hannover',
  bremer: 'bremen', emder: 'emden', zürcher: 'zürich', basler: 'basel', kassler: 'kassel', hallenser: 'halle', hallescher: 'halle', hallesche: 'halle',
  halleschen: 'halle', münsteraner: 'münster', römer: 'rom', mailänder: 'mailand', athener: 'athen', brüsseler: 'brüssel', moskauer: 'moskau',
  kiewer: 'kiew', eckernförder: 'eckernförde', saarbrücker: 'saarbrücken', zweibrücker: 'zweibrücken', havannaer: 'havanna', pekinger: 'peking',
  tokioter: 'tokio', magdeburger: 'magdeburg', venezianische: 'venedig', venezianischen: 'venedig', neapolitaner: 'neapel', 'st-galler': 'st gallen',
};

/** Wortstämme der Länderadjektive, deutsch (mit Endung) und englisch */
export const COUNTRY_ADJECTIVES: Readonly<Record<string, string>> = Object.fromEntries(
  `UA ukrainisch ukrainian|RU russisch russian|DE deutsch german|AT österreichisch austrian|CH schweizerisch swiss|FR französisch french|GB britisch british
  |IT italienisch italian|ES spanisch spanish|PT portugiesisch portuguese|NL niederländisch dutch|BE belgisch belgian|DK dänisch danish|SE schwedisch swedish
  |NO norwegisch norwegian|FI finnisch finnish|IS isländisch icelandic|PL polnisch polish|CZ tschechisch czech|SK slowakisch slovak|HU ungarisch hungarian
  |RO rumänisch romanian|BG bulgarisch bulgarian|RS serbisch serbian|HR kroatisch croatian|SI slowenisch slovenian|BA bosnisch bosnian|GR griechisch greek
  |TR türkisch turkish|CY zyprisch cypriot|AL albanisch albanian|LT litauisch lithuanian|LV lettisch latvian|EE estnisch estonian|BY belarussisch belarusian
  |MD moldauisch moldovan|GE georgisch georgian|AM armenisch armenian|AZ aserbaidschanisch azerbaijani|IL israelisch israeli|PS palästinensisch palestinian
  |LB libanesisch lebanese|SY syrisch syrian|IQ irakisch iraqi|IR iranisch iranian|JO jordanisch jordanian|SA saudisch saudi|YE jemenitisch yemeni
  |EG ägyptisch egyptian|LY libysch libyan|TN tunesisch tunisian|DZ algerisch algerian|MA marokkanisch moroccan|SD sudanesisch sudanese|ET äthiopisch ethiopian
  |SO somalisch somali|KE kenianisch kenyan|NG nigerianisch nigerian|ML malisch malian|ZA südafrikanisch southafrican|US us-amerikanisch american
  |CA kanadisch canadian|MX mexikanisch mexican|BR brasilianisch brazilian|AR argentinisch argentine|CO kolumbianisch colombian|VE venezolanisch venezuelan
  |CL chilenisch chilean|PE peruanisch peruvian|CU kubanisch cuban|HT haitianisch haitian|CN chinesisch chinese|TW taiwanisch taiwanese|JP japanisch japanese
  |KR südkoreanisch southkorean|KP nordkoreanisch northkorean|IN indisch indian|PK pakistanisch pakistani|AF afghanisch afghan|BD bangladeschisch bangladeshi
  |ID indonesisch indonesian|PH philippinisch philippine|TH thailändisch thai|VN vietnamesisch vietnamese|MM myanmarisch burmese|AU australisch australian
  |NZ neuseeländisch newzealand`.split('|').flatMap((row) => {
    const [iso2, ...stems] = row.trim().split(/\s+/);
    return stems.map((s) => [s, iso2]);
  }),
);

/** Nur zusammen mit einem solchen Wort bezeichnet ein Länderadjektiv einen Ort; „ukrainische Armee“ nennt einen Beteiligten. */
export const TERRITORY =
  /^(?:haupt|groß|klein|hafen|grenz|küsten)?(?:stadt|städte|provinz|region|gebiet|küste|grenzgebiet|ort|dorf|insel|hafen|staatsgebiet|territorium|norden|süden|osten|westen|city|town|village|province|capital|port|coast|island|territory|border)$/iu;

/** Länder, deren Name auch etwas anderes heißt: nur nach einer Ortspräposition */
export const DOUBTFUL_COUNTRIES = set('jordan chad island jersey guinea turkey us uk vae dominica niger');

/** Landesadjektive als Hinweis: „im niedersächsischen Husum“ */
export const STATE_ADJECTIVES: Readonly<Record<string, string>> = {
  'baden-württembergisch': 'DE.01', bayerisch: 'DE.02', bayrisch: 'DE.02', hessisch: 'DE.05', niedersächsisch: 'DE.06', 'nordrhein-westfälisch': 'DE.07',
  'rheinland-pfälzisch': 'DE.08', saarländisch: 'DE.09', 'schleswig-holsteinisch': 'DE.10', brandenburgisch: 'DE.11', 'mecklenburg-vorpommerisch': 'DE.12',
  sächsisch: 'DE.13', 'sachsen-anhaltisch': 'DE.14', thüringisch: 'DE.15', texanisch: 'US.TX', kalifornisch: 'US.CA',
};

/** Gleichnamige Großstädte, bei denen Nachrichten ohne Zusatz praktisch immer dieselbe meinen */
export const PREFERRED: Readonly<Record<string, string>> = { barcelona: 'ES', odessa: 'UA', manchester: 'GB' };
