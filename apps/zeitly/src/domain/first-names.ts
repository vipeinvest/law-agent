/** Frequent first names of people working in Austria, only to tell "Huber, Anna" from "Anna, Küche" in a list. */
const NAMES = `
adam adem adnan adrian agnes ahmed ahmet aida albert aleksandar aleksandra alen alex alexander alexandra ali alina almir alois ali amela amina ana andrea andreas andrej andrei andrija angelika anita anna annemarie anton
antonia armin arno astrid attila august ayse ayşe barbara beate beatrix belma ben benjamin bernadette bernd bernhard bianca birgit bogdan bojan boris branka brigitte bruno burak carina carmen caroline cem chiara christa
christian christiane christina christine christoph christopher clara claudia clemens cornelia cristian cristina dagmar damir dalibor daniel daniela danijel danijela dario darko david davor dejan denis denise dennis diana
dieter dietmar dino dominik dominic doris dragan dragana dragica dusan edin edith eduard elena elfriede elias elif elisabeth elke ella ema emil emilia emina emine emir emma emre enes ercan erich erika ernst erwin esra eva
evelyn fabian fatih fatma felix ferdinand ferenc florian francesca franz franziska friedrich fritz gabor gábor gabriel gabriela gabriele georg gerald gerda gerhard gerlinde gernot gertrude gheorghe goran gordana gottfried
gregor gudrun guenter gunter günter günther hakan hamza hanna hannah hannes hans hans-peter harald hasan hatice heidi heike heinrich heinz helena helga helmut herbert hermann herta hilda hubert hülya hüseyin ibrahim ida
igor ildikó ilona ilse ines ingeborg ingrid ioan ion ionela ionut irene irina iris irmgard isabel isabella isabelle istván istvan ivan ivana ivica ivo jakob jan jana janos jános jasmin jasmina jasna jelena jennifer
jessica joachim johann johanna johannes jonas josef josefine josip jovan jovana józsef judith julia julian jürgen kadir kai karin karina karl karoline katalin katarina katharina kathrin katja katrin kemal kerstin kevin
klara klaus konrad kristina kurt ladislav lara larissa lászló laszlo laura lea lejla lena leo leon leonie leopold lidija lina linda lisa ljiljana lorenz luca luka lukas luisa magdalena maja manfred manuel manuela marcel
marco marek margarete margit maria marian marija marijana marina mario marion marko markus marlene marta martha martin martina marvin mateja mathias matteo matthias max maximilian mehmet melanie melisa mercedes merve mia
michael michaela michal mihai mihaela milan milena milica miloš milos mirela miriam mirjana mirko mirza mohamed mohammad mohammed monika moritz muhammed murat mustafa nadine nadja natalia natalie natascha nebojša nedim
nemanja nenad nermin nicolae nicolas nicole niklas nico nikola nikolaus nina noah nora norbert nurcan olga oliver olivia omar oskar osman otto ozan özlem patricia patrick patrik paul paula pavel peter petra philipp philip
pia radu rainer ramona raphael rebecca regina reinhard reinhold renate rene rené renata richard rita robert roland roman romana ronald rosa rosemarie rosmarie roswitha rudolf ruth sabina sabine sabrina samir samuel sandor
sándor sandra sanela sanja sara sarah saša sasa sebastian selim selina selma semir senad senka serkan sibel siegfried sigrid silke silvia simon simona simone sinan slavica slobodan snežana snezana sofia sonja sophia
sophie stefan stefanie stephan stephanie suleyman süleyman susanne suzana svetlana sylvia tamara tanja tarik tatjana teresa theresa theresia thomas tijana tim timo tina tobias tomas tomislav toni ulrich ulrike ursula ute
uwe valentin valentina valerie vanessa vasile vedran vera verena veronika vesna victoria viktor viktoria viktória viorel vladimir walter waltraud werner wilhelm wolfgang yasin yasmin yusuf yvonne zeynep zlatko zoltan
zoltán zoran zsolt zsuzsanna želimir željko zeljko`;
const KNOWN = new Set(NAMES.split(/\s+/));

/** The first word counts: "Anna Maria", "Hans-Peter". */
export const isFirstName = (s: string): boolean => ((w) => KNOWN.has(w) || KNOWN.has(w.split('-')[0]))(s.normalize('NFC').trim().toLowerCase().split(/\s+/)[0]);
