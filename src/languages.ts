export interface Language {
  name: string;
  /** Unicode name of the script it is written in. */
  script: string;
  /** Says up front that a computer is speaking. */
  opening: string;
  /** Played just before the beep that starts recording the reply. */
  closing: string;
  /** A Sarvam voice made for this language. */
  voice: string;
}

export const DEFAULT_LANGUAGE = "te-IN";

export const LANGUAGES: Record<string, Language> = {
  "te-IN": {
    name: "Telugu", script: "Telugu", voice: "shubh_enhi_ads",
    opening: "నమస్కారం! నేను కంప్యూటర్‌ని మాట్లాడుతున్నా. మన ఇంట్లో విషయాలు చెప్తా, వినండి.",
    closing: "అంతే! మీరేమైనా చెప్పాలంటే, బీప్ సౌండ్ వచ్చాక చెప్పండి. మేం వింటాం.",
  },
  "hi-IN": {
    name: "Hindi", script: "Devanagari", voice: "shubh_enhi_ads",
    opening: "नमस्ते! मैं कंप्यूटर बोल रहा हूँ। घर की कुछ बातें बताता हूँ, सुनिए।",
    closing: "बस इतना ही! आपको कुछ कहना हो, तो बीप की आवाज़ के बाद बोलिए। हम सुनेंगे।",
  },
  "ta-IN": {
    name: "Tamil", script: "Tamil", voice: "arun_ta_customer",
    opening: "வணக்கம்! இது கம்ப்யூட்டர் பேசுது. நம்ம வீட்டுல நடக்கிற விஷயங்களை சொல்றேன், கேளுங்க.",
    closing: "அவ்ளோதான்! நீங்க ஏதாவது சொல்லணும்னா, பீப் சத்தம் வந்ததும் சொல்லுங்க. நாங்க கேட்போம்.",
  },
  "kn-IN": {
    name: "Kannada", script: "Kannada", voice: "chetan_kn_conversation",
    opening: "ನಮಸ್ಕಾರ! ನಾನು ಕಂಪ್ಯೂಟರ್ ಮಾತಾಡ್ತಾ ಇದ್ದೀನಿ. ನಮ್ಮ ಮನೆ ವಿಷಯಗಳನ್ನ ಹೇಳ್ತೀನಿ, ಕೇಳಿ.",
    closing: "ಅಷ್ಟೇ! ನೀವೇನಾದ್ರೂ ಹೇಳ್ಬೇಕು ಅಂದ್ರೆ, ಬೀಪ್ ಸೌಂಡ್ ಬಂದ ಮೇಲೆ ಮಾತಾಡಿ. ನಾವು ಕೇಳ್ತೀವಿ.",
  },
  "ml-IN": {
    name: "Malayalam", script: "Malayalam", voice: "midhun_ml_companion",
    opening: "നമസ്കാരം! കമ്പ്യൂട്ടറാണ് സംസാരിക്കുന്നത്. നമ്മുടെ വീട്ടിലെ വിശേഷങ്ങൾ പറയാം, കേട്ടോളൂ.",
    closing: "ഇത്രേയുള്ളൂ! എന്തെങ്കിലും പറയാനുണ്ടെങ്കിൽ, ബീപ് ശബ്ദം കേട്ടിട്ട് പറഞ്ഞോളൂ. ഞങ്ങൾ കേൾക്കാം.",
  },
  "mr-IN": {
    name: "Marathi", script: "Devanagari", voice: "nilesh_mr_conversation",
    opening: "नमस्कार! मी कॉम्प्युटर बोलतोय. आपल्या घरातल्या बातम्या सांगतो, ऐका.",
    closing: "एवढंच! तुम्हाला काही सांगायचं असेल, तर बीपचा आवाज आल्यावर बोला. आम्ही ऐकू.",
  },
  "bn-IN": {
    name: "Bengali", script: "Bengali", voice: "arnab_bn_conversation",
    opening: "নমস্কার! আমি কম্পিউটার বলছি। আমাদের বাড়ির খবর বলছি, শুনুন।",
    closing: "এইটুকুই! আপনি কিছু বলতে চাইলে, বিপ শব্দের পরে বলুন। আমরা শুনব।",
  },
  "gu-IN": {
    name: "Gujarati", script: "Gujarati", voice: "bhavik_gu_conversation",
    opening: "નમસ્તે! હું કમ્પ્યુટર બોલું છું. આપણા ઘરની વાતો કહું છું, સાંભળો.",
    closing: "બસ આટલું જ! તમારે કંઈ કહેવું હોય, તો બીપ વાગે પછી બોલજો. અમે સાંભળીશું.",
  },
  "pa-IN": {
    name: "Punjabi", script: "Gurmukhi", voice: "anand_pa_conversation",
    opening: "ਨਮਸਤੇ! ਮੈਂ ਕੰਪਿਊਟਰ ਬੋਲ ਰਿਹਾ ਹਾਂ। ਘਰ ਦੀਆਂ ਗੱਲਾਂ ਦੱਸਦਾ ਹਾਂ, ਸੁਣੋ।",
    closing: "ਬੱਸ ਇੰਨਾ ਹੀ! ਜੇ ਤੁਸੀਂ ਕੁਝ ਕਹਿਣਾ ਹੈ, ਤਾਂ ਬੀਪ ਦੀ ਆਵਾਜ਼ ਤੋਂ ਬਾਅਦ ਬੋਲੋ। ਅਸੀਂ ਸੁਣਾਂਗੇ।",
  },
  "od-IN": {
    name: "Odia", script: "Oriya", voice: "niranjan_or_companion",
    opening: "ନମସ୍କାର! ମୁଁ କମ୍ପ୍ୟୁଟର କହୁଛି। ଆମ ଘରର କଥା କହୁଛି, ଶୁଣନ୍ତୁ।",
    closing: "ଏତିକି! ଆପଣ କିଛି କହିବାକୁ ଚାହିଁଲେ, ବିପ୍ ଶବ୍ଦ ପରେ କୁହନ୍ତୁ। ଆମେ ଶୁଣିବୁ।",
  },
};

export function languageOf(code: string): Language {
  const language = LANGUAGES[code];
  if (!language) throw new Error(`Bulletins can't be made in ${code}`);
  return language;
}
