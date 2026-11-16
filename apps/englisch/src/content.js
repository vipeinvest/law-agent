/* English Explorer – Inhalte: 12 Themen mit je 8 Wörtern und einem Satzmuster (Niveau pre-A1 bis A1).
 * Wort: [englisch, deutsch, Bild, Satzform]. Bild ist ein Emoji, eine Farbe ("#...") oder eine Zahl ("n:3").
 * Satzform: wie das Wort im Mustersatz steht (Mehrzahl oder mit Artikel), wenn es vom Wort abweicht. */
window.EN_CONTENT = {
  UNITS: [
    { id: 'colours', en: 'Colours', de: 'Farben', icon: '🎨', tpl: "It's {w}.", deTpl: 'Es ist {d}.', ask: 'What colour is it?', words: [
      ['red', 'rot', '#d62828'], ['blue', 'blau', '#1d5fd1'], ['green', 'grün', '#2e9e4f'], ['yellow', 'gelb', '#f4d21f'],
      ['orange', 'orange', '#f08a1c'], ['pink', 'rosa', '#f58fc0'], ['black', 'schwarz', '#1b1b1b'], ['white', 'weiß', '#ffffff'],
    ] },
    { id: 'numbers', en: 'Numbers', de: 'Zahlen', icon: '🔢', tpl: "It's number {w}.", deTpl: 'Es ist die Nummer {d}.', ask: 'What number is it?', words: [
      ['one', 'eins', 'n:1'], ['two', 'zwei', 'n:2'], ['three', 'drei', 'n:3'], ['four', 'vier', 'n:4'], ['five', 'fünf', 'n:5'], ['six', 'sechs', 'n:6'],
      ['seven', 'sieben', 'n:7'], ['eight', 'acht', 'n:8'], ['nine', 'neun', 'n:9'], ['ten', 'zehn', 'n:10'], ['eleven', 'elf', 'n:11'], ['twelve', 'zwölf', 'n:12'],
    ] },
    { id: 'animals', en: 'Animals', de: 'Tiere', icon: '🐶', tpl: "I've got a {w}.", deTpl: 'Ich habe {d}.', ask: 'Have you got a pet?', words: [
      ['cat', 'eine Katze', '🐱'], ['dog', 'einen Hund', '🐶'], ['horse', 'ein Pferd', '🐴'], ['cow', 'eine Kuh', '🐮'],
      ['pig', 'ein Schwein', '🐷'], ['bird', 'einen Vogel', '🐦'], ['fish', 'einen Fisch', '🐟'], ['rabbit', 'ein Kaninchen', '🐰'],
    ] },
    { id: 'food', en: 'Food', de: 'Essen', icon: '🍎', tpl: 'I like {w}.', deTpl: 'Ich mag {d}.', ask: 'What do you like?', words: [
      ['apple', 'Äpfel', '🍎', 'apples'], ['banana', 'Bananen', '🍌', 'bananas'], ['bread', 'Brot', '🍞'], ['cheese', 'Käse', '🧀'],
      ['egg', 'Eier', '🥚', 'eggs'], ['milk', 'Milch', '🥛'], ['water', 'Wasser', '💧'], ['cake', 'Kuchen', '🍰'],
    ] },
    { id: 'family', en: 'Family', de: 'Familie', icon: '👨‍👩‍👧', tpl: 'This is my {w}.', deTpl: 'Das ist {d}.', ask: 'Who is this?', words: [
      ['mother', 'meine Mutter', '👩'], ['father', 'mein Vater', '👨'], ['sister', 'meine Schwester', '👧'], ['brother', 'mein Bruder', '👦'],
      ['baby', 'mein Baby', '👶'], ['grandma', 'meine Oma', '👵'], ['grandpa', 'mein Opa', '👴'], ['family', 'meine Familie', '👨‍👩‍👧‍👦'],
    ] },
    { id: 'school', en: 'School', de: 'Schule', icon: '🎒', tpl: 'Can I have the {w}, please?', deTpl: 'Kann ich bitte {d} haben?', ask: 'What is in your schoolbag?', words: [
      ['book', 'das Buch', '📖'], ['pencil', 'den Bleistift', '✏️'], ['pen', 'den Kuli', '🖊️'], ['ruler', 'das Lineal', '📏'],
      ['scissors', 'die Schere', '✂️'], ['schoolbag', 'die Schultasche', '🎒'], ['chair', 'den Sessel', '🪑'], ['computer', 'den Computer', '💻'],
    ] },
    { id: 'body', en: 'My body', de: 'Mein Körper', icon: '🖐️', tpl: 'Touch your {w}.', deTpl: 'Berühre {d}.', ask: 'Simon says …', words: [
      ['eye', 'dein Auge', '👁️'], ['ear', 'dein Ohr', '👂'], ['nose', 'deine Nase', '👃'], ['mouth', 'deinen Mund', '👄'],
      ['hand', 'deine Hand', '✋'], ['foot', 'deinen Fuß', '🦶'], ['leg', 'dein Bein', '🦵'], ['arm', 'deinen Arm', '💪'],
    ] },
    { id: 'clothes', en: 'Clothes', de: 'Kleidung', icon: '👕', tpl: "I'm wearing {w}.", deTpl: 'Ich trage {d}.', ask: 'What are you wearing?', words: [
      ['T-shirt', 'ein T-Shirt', '👕', 'a T-shirt'], ['trousers', 'eine Hose', '👖'], ['dress', 'ein Kleid', '👗', 'a dress'], ['shoes', 'Schuhe', '👟'],
      ['socks', 'Socken', '🧦'], ['cap', 'eine Kappe', '🧢', 'a cap'], ['jacket', 'eine Jacke', '🧥', 'a jacket'], ['scarf', 'einen Schal', '🧣', 'a scarf'],
    ] },
    { id: 'weather', en: 'Weather', de: 'Wetter', icon: '⛅', tpl: "It's {w} today.", deTpl: 'Heute ist es {d}.', ask: "What's the weather like?", words: [
      ['sunny', 'sonnig', '☀️'], ['rainy', 'regnerisch', '🌧️'], ['cloudy', 'bewölkt', '☁️'], ['snowy', 'verschneit', '❄️'],
      ['windy', 'windig', '🌬️'], ['hot', 'heiß', '🥵'], ['cold', 'kalt', '🥶'], ['stormy', 'stürmisch', '⛈️'],
    ] },
    { id: 'house', en: 'At home', de: 'Zu Hause', icon: '🏠', tpl: 'Where is the {w}?', deTpl: 'Wo ist {d}?', ask: 'Look around!', words: [
      ['house', 'das Haus', '🏠'], ['door', 'die Tür', '🚪'], ['bed', 'das Bett', '🛏️'], ['sofa', 'das Sofa', '🛋️'],
      ['bath', 'die Badewanne', '🛁'], ['lamp', 'die Lampe', '💡'], ['key', 'der Schlüssel', '🔑'], ['tree', 'der Baum', '🌳'],
    ] },
    { id: 'traffic', en: 'Traffic', de: 'Verkehr', icon: '🚌', tpl: 'I go by {w}.', deTpl: 'Ich fahre mit {d}.', ask: 'How do you go to school?', words: [
      ['bus', 'dem Bus', '🚌'], ['bike', 'dem Rad', '🚲'], ['car', 'dem Auto', '🚗'], ['train', 'dem Zug', '🚆'],
      ['tram', 'der Straßenbahn', '🚋'], ['plane', 'dem Flugzeug', '✈️'], ['boat', 'dem Boot', '⛵'], ['taxi', 'dem Taxi', '🚕'],
    ] },
    { id: 'hobbies', en: 'I can …', de: 'Ich kann …', icon: '⚽', tpl: 'I can {w}.', deTpl: 'Ich kann {d}.', ask: 'What can you do?', words: [
      ['swim', 'schwimmen', '🏊'], ['sing', 'singen', '🎤'], ['dance', 'tanzen', '💃'], ['paint', 'malen', '🎨'],
      ['run', 'laufen', '🏃'], ['cook', 'kochen', '🍳'], ['play football', 'Fußball spielen', '⚽'], ['play the guitar', 'Gitarre spielen', '🎸'],
    ] },
  ],
  // Kurze Reime zum Mitsprechen (eigene Texte), einer pro Thema.
  CHANTS: {
    colours: ['Red and yellow, green and blue,', 'I like colours – how about you?'],
    numbers: ['One, two, three – count with me!', 'Four, five, six – pick up sticks!'],
    animals: ['A cat, a dog, a pig, a cow,', 'Hello, animals – hello, now!'],
    food: ['An apple, an egg, some bread and cheese,', 'Can I have some cake now, please?'],
    family: ['Mother, father, sister, brother,', 'In my family we help each other.'],
    school: ['Open your book, pick up your pen,', 'Count to ten and start again!'],
    body: ['Touch your nose and touch your ear,', 'Clap your hands – we are here!'],
    clothes: ['Put on your socks, put on your shoes,', 'A cap, a jacket – which one do you choose?'],
    weather: ['Sunny, rainy, windy, cold,', 'Weather changes – so I am told.'],
    house: ['Open the door and come inside,', 'Under the bed is where I hide!'],
    traffic: ['By bus, by bike, by tram, by train,', 'Off we go in sun and rain!'],
    hobbies: ['I can swim and I can sing,', 'I can do most anything!'],
  },
};
