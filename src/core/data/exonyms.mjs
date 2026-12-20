/**
 * Geprüfte Namensformen für Orte außerhalb ihrer Landessprache.
 * Je Eintrag: Ländercode, dann Namen; der erste ist der angezeigte (deutsche) Name.
 * GeoNames kennzeichnet seine Alternativnamen nicht nach Sprache (dort steht z. B. „Essen“ als Name für Hessen),
 * deshalb werden sie nicht ungeprüft übernommen. build-gazetteer.mjs bricht ab, wenn ein Eintrag keinen Ort trifft.
 */
export const CITY_EXONYMS = `
DE München,Munich|DE Nürnberg,Nuremberg|DE Köln,Cologne|DE Hannover,Hanover|DE Braunschweig,Brunswick|DE Koblenz,Coblenz
AT Wien,Vienna|AT Klagenfurt,Klagenfurt am Wörthersee|CH Zürich,Zurich|CH Genf,Geneva,Genève|CH Basel,Basle|CH Bern,Berne|CH Luzern,Lucerne
CH Lausanne|CH Freiburg im Üechtland,Fribourg|CH Neuenburg,Neuchâtel|CH Sitten,Sion
IT Rom,Rome,Roma|IT Mailand,Milan,Milano|IT Turin,Torino|IT Venedig,Venice,Venezia|IT Florenz,Florence,Firenze|IT Neapel,Naples,Napoli
IT Genua,Genoa,Genova|IT Bozen,Bolzano|IT Meran,Merano|IT Brixen,Bressanone|IT Padua,Padova|IT Triest,Trieste|IT Verona|IT Bologna|IT Syrakus,Siracusa,Syracuse
FR Paris|FR Straßburg,Strasbourg|FR Nizza,Nice|FR Marseille,Marseilles|FR Lyon,Lyons|FR Mülhausen,Mulhouse|FR Dünkirchen,Dunkirk,Dunkerque|FR Bordeaux|FR Colmar
BE Brüssel,Brussels,Bruxelles|BE Antwerpen,Antwerp|BE Gent,Ghent|BE Brügge,Bruges,Brugge|BE Lüttich,Liège|BE Ostende,Ostend,Oostende|BE Löwen,Leuven|BE Namur
NL Den Haag,The Hague|NL Amsterdam|NL Rotterdam|NL Nimwegen,Nijmegen|LU Luxemburg-Stadt,Luxembourg City
DK Kopenhagen,Copenhagen,København|DK Aarhus,Århus|DK Aalborg,Ålborg|DK Apenrade,Aabenraa,Åbenrå|DK Hadersleben,Haderslev|DK Sonderburg,Sønderborg|DK Tondern,Tønder|DK Esbjerg|DK Odense|DK Kolding
SE Göteborg,Gothenburg|SE Malmö|SE Stockholm|NO Oslo|NO Bergen|FI Helsinki|IS Reykjavik,Reykjavík
PL Warschau,Warsaw,Warszawa|PL Krakau,Kraków,Krakow,Cracow|PL Danzig,Gdańsk,Gdansk|PL Breslau,Wrocław,Wroclaw|PL Posen,Poznań,Poznan|PL Stettin,Szczecin|PL Lodz,Łódź|PL Kattowitz,Katowice|PL Lublin|PL Rzeszow,Rzeszów|PL Bialystok,Białystok|PL Swinemünde,Świnoujście|PL Gdingen,Gdynia
CZ Prag,Prague,Praha|CZ Brünn,Brno|CZ Pilsen,Plzeň,Plzen|CZ Ostrau,Ostrava|CZ Karlsbad,Karlovy Vary
SK Pressburg,Bratislava|SK Kaschau,Košice,Kosice|HU Budapest|HU Szeged|SI Laibach,Ljubljana|SI Maribor|HR Zagreb|HR Split|HR Dubrovnik|HR Rijeka
RS Belgrad,Belgrade,Beograd|RS Novi Sad|RS Nisch,Niš,Nis|BA Sarajevo|BA Banja Luka|BA Mostar|ME Podgorica|MK Skopje|XK Pristina,Prishtina,Prishtinë|XK Mitrovica,Mitrovicë|AL Tirana
RO Bukarest,Bucharest,București|RO Temeswar,Timișoara,Timisoara|RO Klausenburg,Cluj-Napoca|RO Hermannstadt,Sibiu|RO Constanta,Constanța|BG Sofia|BG Warna,Varna|BG Plowdiw,Plovdiv
GR Athen,Athens|GR Thessaloniki,Saloniki|GR Piräus,Piraeus|CY Nikosia,Nicosia|CY Limassol|CY Larnaka,Larnaca|MT Valletta
PT Lissabon,Lisbon,Lisboa|PT Porto|ES Madrid|ES Barcelona|ES Sevilla,Seville|ES Saragossa,Zaragoza|ES Valencia|ES Malaga,Málaga|ES Cordoba,Córdoba|ES Palma,Palma de Mallorca|ES Bilbao|ES Ceuta|ES Melilla
GB London|GB Edinburgh|GB Manchester|GB Birmingham|GB Belfast|GB Cardiff|GB Glasgow|GB Liverpool|IE Dublin
EE Tallinn|EE Narwa,Narva|LV Riga|LV Dünaburg,Daugavpils|LT Vilnius,Wilna|LT Kaunas|LT Klaipeda,Klaipėda,Memel
RU Moskau,Moscow,Moskva|RU Sankt Petersburg,Saint Petersburg,St. Petersburg,St Petersburg|RU Kaliningrad,Königsberg|RU Rostow am Don,Rostow,Rostov-on-Don|RU Belgorod|RU Kursk|RU Brjansk,Bryansk|RU Woronesch,Voronezh|RU Wolgograd,Volgograd|RU Saratow,Saratov|RU Krasnodar|RU Sotschi,Sochi|RU Noworossijsk,Novorossiysk|RU Jekaterinburg,Yekaterinburg|RU Nowosibirsk,Novosibirsk|RU Wladiwostok,Vladivostok|RU Grosny,Grozny|RU Machatschkala,Makhachkala|RU Murmansk|RU Smolensk|RU Kasan,Kazan|RU Nischni Nowgorod,Nizhny Novgorod,Nizhniy Novgorod|RU Tula|RU Samara|RU Ufa|RU Perm|RU Engels,Engel’s|RU Taganrog|RU Rjasan,Ryazan|RU Twer,Tver|RU Wologda,Vologda|RU Archangelsk,Arkhangelsk|RU Pskow,Pskov|RU Irkutsk|RU Tscheljabinsk,Chelyabinsk
BY Minsk|BY Brest|BY Gomel,Homyel,Homel|BY Grodno,Hrodna|MD Chisinau,Chișinău,Chişinău|MD Tiraspol
UA Kiew,Kyiv,Kyjiw,Kiev|UA Charkiw,Kharkiv,Charkow,Kharkov|UA Odessa,Odesa|UA Lwiw,Lviv,Lemberg|UA Dnipro,Dnipropetrowsk|UA Donezk,Donetsk|UA Luhansk,Lugansk|UA Saporischschja,Zaporizhzhia,Zaporizhzhya,Saporischja|UA Mykolajiw,Mykolaiv,Mykolayiv|UA Cherson,Kherson|UA Mariupol|UA Sumy|UA Tschernihiw,Chernihiv|UA Poltawa,Poltava|UA Krywyj Rih,Kryvyi Rih,Kryvyy Rih|UA Kramatorsk|UA Slowjansk,Sloviansk,Sloviansʼk,Slavyansk|UA Pokrowsk,Pokrovsk|UA Bachmut,Bakhmut|UA Sewastopol,Sevastopol|UA Simferopol|UA Kertsch,Kerch|UA Jalta,Yalta|UA Melitopol|UA Berdjansk,Berdyansk,Berdiansk|UA Winnyzja,Vinnytsia|UA Riwne,Rivne|UA Ternopil|UA Schytomyr,Zhytomyr|UA Iwano-Frankiwsk,Ivano-Frankivsk|UA Uschhorod,Uzhhorod|UA Luzk,Lutsk|UA Tscherkassy,Cherkasy|UA Krementschuk,Kremenchuk|UA Nikopol|UA Enerhodar|UA Kupjansk,Kupiansk|UA Isjum,Izium,Izyum|UA Chmelnyzkyj,Khmelnytskyi|UA Ismajil,Izmail
TR Istanbul|TR Ankara|TR Izmir,İzmir|TR Antalya|TR Diyarbakir,Diyarbakır|TR Gaziantep|TR Adana|TR Bursa|TR Trabzon|TR Antakya
GE Tiflis,Tbilisi|GE Batumi|AM Eriwan,Yerevan,Jerewan|AZ Baku|KZ Almaty|KZ Astana|UZ Taschkent,Tashkent|UZ Samarkand|KG Bischkek,Bishkek|TJ Duschanbe,Dushanbe|TM Aschgabat,Ashgabat|MN Ulaanbaatar,Ulan Bator
IL Jerusalem|IL Tel Aviv|IL Haifa|IL Aschdod,Ashdod|IL Aschkelon,Ashkelon|IL Beerscheba,Beersheba|IL Eilat|IL Sderot|IL Nazareth|IL Kiryat Schmona,Kiryat Shmona
PS Gaza-Stadt,Gaza City|PS Rafah,Rafach|PS Chan Junis,Khan Yunis,Khan Younis,Chan Yunis|PS Ramallah|PS Dschenin,Jenin|PS Nablus|PS Hebron|PS Bethlehem|PS Dschabalia,Jabalia,Jabalya|PS Deir al-Balah,Dayr al Balaḩ|PS Tulkarm,Tulkarem|PS Jericho
LB Beirut|LB Sidon,Saïda|LB Tyros,Tyre|LB Baalbek|SY Damaskus,Damascus|SY Aleppo|SY Homs|SY Idlib|SY Latakia|SY Deir ez-Zor,Deir Ezzor|SY Daraa,Dar'a|SY Hama|SY Rakka,Raqqa,Ar Raqqah|JO Amman|JO Akaba,Aqaba
IQ Bagdad,Baghdad|IQ Mossul,Mosul|IQ Basra|IQ Erbil,Arbil|IQ Kirkuk|IQ Sulaimanija,Sulaymaniyah|IQ Nadschaf,Najaf|IR Teheran,Tehran|IR Isfahan|IR Maschhad,Mashhad|IR Täbris,Tabriz|IR Schiras,Shiraz|IR Ghom,Qom|IR Buschehr,Bushehr|IR Bandar Abbas|IR Natanz|IR Ahwas,Ahvaz
SA Riad,Riyadh|SA Dschidda,Jeddah|SA Mekka,Mecca|SA Medina|YE Sanaa,Sana'a|YE Aden|YE Hodeida,Hodeidah,Al Ḩudaydah|YE Taiz,Ta‘izz|OM Maskat,Muscat|AE Dubai|AE Abu Dhabi|QA Doha|KW Kuwait-Stadt,Kuwait City|BH Manama
EG Kairo,Cairo|EG Alexandria|EG Sues,Suez|EG Port Said|EG Scharm el-Scheich,Sharm el-Sheikh,Sharm el Sheikh|EG Luxor|EG Hurghada|LY Tripolis,Tripoli|LY Bengasi,Benghazi|LY Misrata|LY Derna|TN Tunis|TN Sfax|DZ Algier,Algiers|DZ Oran|MA Rabat|MA Casablanca|MA Marrakesch,Marrakesh,Marrakech|MA Tanger,Tangier
SD Khartum,Khartoum|SD Omdurman|SD Al-Faschir,El Fasher,Al Fashir|SD Port Sudan|SD Nyala|SS Juba|ET Addis Abeba,Addis Ababa|ET Mekelle|ER Asmara|DJ Dschibuti-Stadt,Djibouti City,Djibouti|SO Mogadischu,Mogadishu|SO Kismayo|KE Nairobi|KE Mombasa|UG Kampala|RW Kigali|BI Bujumbura|TZ Daressalam,Dar es Salaam|TZ Dodoma
CD Kinshasa|CD Goma|CD Bukavu|CD Lubumbashi|CG Brazzaville|CM Jaunde,Yaoundé|CM Duala,Douala|CF Bangui|TD N’Djamena,N'Djamena|NE Niamey|NE Agadez|ML Bamako|ML Gao|ML Timbuktu|BF Ouagadougou|SN Dakar|CI Abidjan|GH Accra|NG Lagos|NG Abuja|NG Maiduguri|NG Kano|MR Nouakchott|LR Monrovia|SL Freetown|GN Conakry|TG Lomé|BJ Cotonou
ZA Kapstadt,Cape Town|ZA Johannesburg|ZA Durban|ZA Pretoria|AO Luanda|MZ Maputo|ZW Harare|ZM Lusaka|NA Windhuk,Windhoek|MG Antananarivo|MW Lilongwe
IN Neu-Delhi,New Delhi|IN Delhi|IN Mumbai,Bombay|IN Kalkutta,Kolkata|IN Bangalore,Bengaluru|IN Chennai,Madras|IN Srinagar|IN Hyderabad|PK Islamabad|PK Karatschi,Karachi|PK Lahore|PK Peschawar,Peshawar|PK Quetta|PK Rawalpindi|AF Kabul|AF Kandahar|AF Herat|AF Dschalalabad,Jalalabad|AF Masar-e Scharif,Mazar-e Sharif,Mazār-e Sharīf|AF Kundus,Kunduz|BD Dhaka,Dakka|NP Kathmandu|LK Colombo|MM Rangun,Yangon|MM Mandalay|MM Naypyidaw,Nay Pyi Taw
CN Peking,Beijing|CN Shanghai|CN Kanton,Guangzhou|CN Shenzhen|CN Wuhan|CN Chongqing|CN Tianjin|CN Ürümqi,Urumqi|CN Lhasa|CN Chengdu|HK Hongkong,Hong Kong|MO Macau,Macao|TW Taipeh,Taipei|TW Kaohsiung|TW Hualien|JP Tokio,Tokyo|JP Osaka,Ōsaka|JP Kyoto,Kyōto|JP Hiroshima|JP Fukushima|JP Nagasaki|KR Seoul|KR Busan|KP Pjöngjang,Pyongyang
VN Hanoi|VN Ho-Chi-Minh-Stadt,Ho Chi Minh City,Saigon|TH Bangkok|KH Phnom Penh|LA Vientiane|MY Kuala Lumpur|ID Jakarta|PH Manila|TL Dili|PG Port Moresby
US New York,New York City|US Washington,Washington D.C.,Washington DC|US Los Angeles|US San Francisco|US Chicago|US Houston|US Miami|US Boston|US Philadelphia|US Atlanta|US Dallas|US Seattle|US Denver|US Detroit|US Minneapolis|US New Orleans|US Las Vegas
CA Toronto|CA Montréal,Montreal|CA Ottawa|CA Vancouver|CA Québec,Quebec City|MX Mexiko-Stadt,Mexico City|MX Tijuana|MX Ciudad Juárez|MX Guadalajara|CU Havanna,Havana,La Habana|HT Port-au-Prince|DO Santo Domingo|GT Guatemala-Stadt,Guatemala City|PA Panama-Stadt,Panama City|SV San Salvador|HN Tegucigalpa|NI Managua|CR San José
CO Bogota,Bogotá|CO Medellín,Medellin|CO Cali|VE Caracas|VE Maracaibo|EC Quito|EC Guayaquil|PE Lima|BO La Paz|BR Rio de Janeiro|BR São Paulo,Sao Paulo|BR Brasilia,Brasília|BR Manaus|BR Belém|AR Buenos Aires|CL Santiago de Chile,Santiago|UY Montevideo|PY Asuncion,Asunción
AU Sydney|AU Melbourne|AU Brisbane|AU Perth|AU Canberra|AU Darwin|AU Adelaide|NZ Wellington|NZ Auckland|NZ Christchurch
`;

/** Großregionen (GeoNames admin1) mit deutschem Anzeigenamen; Code, dann weitere Namensformen. */
export const REGION_EXONYMS = `
DE.01 Baden-Württemberg|DE.02 Bayern,Bavaria|DE.03 Land Bremen|DE.04 Land Hamburg|DE.05 Hessen,Hesse|DE.06 Niedersachsen,Lower Saxony|DE.07 Nordrhein-Westfalen,North Rhine-Westphalia,NRW
DE.08 Rheinland-Pfalz,Rhineland-Palatinate|DE.09 Saarland|DE.10 Schleswig-Holstein|DE.11 Brandenburg|DE.12 Mecklenburg-Vorpommern,Mecklenburg-Western Pomerania|DE.13 Sachsen,Saxony|DE.14 Sachsen-Anhalt,Saxony-Anhalt|DE.15 Thüringen,Thuringia|DE.16 Land Berlin
PS.GZ Gazastreifen,Gaza Strip,Gaza|PS.WE Westjordanland,West Bank|UA.11 Krim,Crimea
AT.07 Tirol,Tyrol|AT.02 Kärnten,Carinthia|AT.06 Steiermark,Styria|AT.08 Vorarlberg|AT.01 Burgenland|AT.03 Niederösterreich,Lower Austria|AT.04 Oberösterreich,Upper Austria
CH.TI Tessin,Ticino|CH.VS Wallis,Valais|CH.GR Graubünden,Grisons
IT.15 Sizilien,Sicily|IT.14 Sardinien,Sardinia|IT.09 Lombardei,Lombardy|IT.16 Toskana,Tuscany|IT.20 Venetien,Veneto|IT.03 Kalabrien,Calabria|IT.13 Apulien,Apulia|IT.17 Trentino-Südtirol,Südtirol,South Tyrol|IT.04 Kampanien,Campania|IT.05 Emilia-Romagna
ES.56 Katalonien,Catalonia|ES.51 Andalusien,Andalusia|ES.07 Balearen,Balearic Islands,Mallorca|ES.53 Kanaren,Canary Islands,Kanarische Inseln|ES.58 Galicien,Galicia|ES.59 Baskenland,Basque Country
GB.ENG England|GB.SCT Schottland,Scotland|GB.WLS Wales|GB.NIR Nordirland,Northern Ireland
FR.94 Korsika,Corsica|FR.53 Bretagne,Brittany|FR.28 Normandie,Normandy
RU.12 Tschetschenien,Chechnya|RU.17 Dagestan
IN.12 Jammu und Kashmir,Jammu and Kashmir
CN.13 Xinjiang|CN.14 Tibet
`;

/** Inseln, die bei GeoNames keine Siedlung sind. */
export const DE_ISLANDS = ['Sylt', 'Föhr', 'Amrum', 'Rügen', 'Usedom', 'Fehmarn', 'Pellworm', 'Helgoland'];

/** Geläufige Ländernamen, die weder CLDR noch GeoNames als Anzeigenamen führen. */
export const COUNTRY_ALIASES = `
US USA,Vereinigte Staaten von Amerika,United States of America,United States,U.S.,US,U.S.A.|GB Großbritannien,Vereinigtes Königreich,United Kingdom,Great Britain,Britain,UK,U.K.|NL Niederlande,Holland,The Netherlands,Netherlands
CZ Tschechien,Tschechische Republik,Czech Republic,Czechia|TR Türkei,Turkey,Türkiye|CI Elfenbeinküste,Côte d'Ivoire,Cote d'Ivoire,Ivory Coast|PS Palästina,Palestine,Palästinensische Gebiete,Palestinian Territories,Palästinensergebiete
CD Demokratische Republik Kongo,DR Kongo,DR Congo,Democratic Republic of the Congo,Democratic Republic of Congo,DRC|CG Republik Kongo,Republic of the Congo,Congo Republic
MM Myanmar,Burma,Birma|BY Belarus,Weißrussland,Belarussland|MD Moldau,Republik Moldau,Moldawien,Moldova|MK Nordmazedonien,North Macedonia|SZ Eswatini,Swasiland,Swaziland|KP Nordkorea,North Korea|KR Südkorea,South Korea|CN China,Volksrepublik China
AE Vereinigte Arabische Emirate,United Arab Emirates,UAE,U.A.E.,VAE,Emirate|SA Saudi-Arabien,Saudi Arabia|BA Bosnien-Herzegowina,Bosnien und Herzegowina,Bosnia and Herzegovina,Bosnia-Herzegovina,Bosnien,Bosnia|RU Russland,Russische Föderation,Russian Federation,Russia
TL Osttimor,Timor-Leste,East Timor|CV Kap Verde,Cabo Verde,Cape Verde|SY Syrien,Syria|VA Vatikan,Vatican,Vatikanstadt|LA Laos|VN Vietnam|IR Iran|SS Südsudan,South Sudan|CF Zentralafrikanische Republik,Central African Republic|NZ Neuseeland,New Zealand|ZA Südafrika,South Africa|TT Trinidad und Tobago|HK Hongkong,Hong Kong|MO Macau,Macao|TW Taiwan|GM Gambia|BS Bahamas|CW Curaçao,Curacao|RE Réunion|XK Kosovo
`;
