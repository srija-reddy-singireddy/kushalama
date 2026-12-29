# kushalama

**The family chat, for the one who can't read it.**

Kushalama turns a family's news into a short, simple phone call in a grandparent's own language. They can talk back after the beep, and the family gets to hear them.

_Kushalama?_ (కుశలమా?) is Telugu for "Are you well?"

Made for the Sarvam Year-End Hackathon 2026, in the track "Call Family More".

## The problem

Family news now arrives as messages. A grandparent who can't read them, or who has a phone with buttons, misses it. Someone has to remember to ring and pass it on, and the small things get lost between the good mornings and the forwards.

They don't need another app. They need the phone to ring.

Kushalama doesn't replace ringing them yourself. It gives everyone something to talk about when they do.

## What works today

Every feature has a label that says how far it has got.

| Feature                    | Status           | Notes                                                                  |
| -------------------------- | ---------------- | ---------------------------------------------------------------------- |
| News filter                | **Working**      | Picks out real news, and holds anything sensitive for a person         |
| Ten languages              | **Working**      | Casual, spoken words, read aloud slowly. See [Languages](#languages)   |
| Photos                     | **Working**      | Describes a photo, and reads the words on certificates and invitations |
| Sample family              | **Working**      | Open `/sample`. No sign-in needed                                      |
| WhatsApp chat upload       | **Working**      | Tried with sample chats, not yet with a real family's                  |
| Phone calls                | **Working**      | A real phone has rung and played a bulletin. Test numbers only for now |
| Telegram groups            | **Working**      | Reads a real group. Sending spoken replies back is not tried yet       |
| Telegram, one to one       | **Working**      | Takes in news and answers, one to one. Tried by us with a real account |
| Spoken replies             | Built            | Not tried on a real call yet                                           |
| Voice notes                | Built            | Not tried with a real family's voice notes yet                         |
| Calls on chosen days       | Built            | Makes the bulletin and calls by itself. Not tried on a real call yet   |
| Several families           | Built            | One person can have separate families, each with its own groups         |
| Call now                   | Built            | One press makes the bulletin and rings, without waiting for the time   |
| Check-in calls             | Built            | Rings to ask how they are when there's no news. Not tried for real yet |
| Locked storage             | Built            | Words, names, numbers, photos and audio are encrypted before storing   |
| Billing                    | Preview          | Free during the hackathon. The page only shows how paying will work    |
| Texting us on WhatsApp     | Built            | Takes news in. Can't answer until Meta verifies the business           |

**Spoken replies and voice notes have not been used for real yet.** Texting us on WhatsApp has only been tried with one number.

## For hackathon judges

**Best way to test: Telegram.** It takes in news and answers you, both in a family group and one to one. WhatsApp takes in news too, but can't reply until Meta verifies the business.

In a group, the bot says hello when it is connected, then reads quietly. One to one, it answers your news.

**No Google account needed:** on the [sign-in page](https://kushalama.onrender.com/app), press "Hackathon judge login" and choose a judge or "+ New judge". It opens with a small made-up family, ready for "Make the bulletin". You can press Call too: it rings the developer's test phone, never the grandparent's, so press play to hear the bulletin yourself. Anyone can open a judge account, so please don't add private details.

Two limits for now:

- **Calls only ring phones on our test list.** You can still make a bulletin and listen to it on the page.
- **The spoken replies on the website are made-up examples,** and are labelled that way.

### Test it on Telegram

1. **Sign in with Google** at [kushalama.onrender.com/app](https://kushalama.onrender.com/app) and create a family.
2. **Choose a language.** Under People, add a grandparent with the language you want to hear. If you skip this, the bulletin is in Telugu.
3. **Connect Telegram.** Open Groups and platforms, then the Telegram tab. Each link works once, for 15 minutes.
   - One to one: press "Chat with our bot", then "Open Telegram and press Start". In Telegram, press Start. The bot welcomes you.
   - Family group: press "Connect a Telegram group", then "Open Telegram and choose the group". Pick a group and add the bot. It says hello in the group.
4. **Share news.** Send a text, a photo or a voice note under 30 seconds, such as "Meena won first prize in drawing!" One to one, the bot answers "Got it". If you send several in a row, it answers once every ten minutes. Everything it reads shows up under Messages on the website.
5. **Make the bulletin.** On the website, open Bulletins and press "Make the bulletin". It takes about a minute. One to one, you can press "Make the call now" under the bot's answer instead. That makes the bulletin too, and only rings phones on our test list.
6. **Listen to it.** The new bulletin opens under Bulletins. Press play, and press "What it says" to read the words. Anything private waits there for you to decide.

Send `/stop` to disconnect. In a group, that also deletes what the bot read there.

### Other ways to look around

You don't have to wait for the scheduled call.

1. **Look around without signing in.** Open [the sample family](https://kushalama.onrender.com/sample) and play its bulletin.
2. **Sign in with Google** and start a family. Everything is free during the hackathon.
3. **Add yourself under People,** with your own number and language, and tick that you agree to be called.
4. **Share some news** under Messages. Try a real update, a "good morning", and something private.
5. **On the Overview, press "Call … now".** It makes the bulletin and rings straight away. You can also press "Make it now" to only make the bulletin and listen to it on the page.

Calls only ring phones on our own test list for now, from 9 AM to 9 PM India time. To hear one on your own phone, send us your number from Settings, under Support, and we'll add it. Without that, you can still make bulletins and play them on the page.

## How it works

1. **The family shares news.** They send a message or a photo on the website, or one person uploads the family group's exported WhatsApp chat. The export is opened in the browser, so its photos and videos never leave the phone. They can also text Kushalama's own WhatsApp number, one to one, and send news, photos, voice notes or an exported chat there. _(It takes news in, but can't reply yet)_
2. **Kushalama finds what matters.** Greetings, forwards and chores are skipped, and follow-ups are joined into one update. Illness, death and "don't tell her" wait for someone in the family to decide.
3. **It writes a short script** in the listener's language, the way people talk at home. The script is translated back and compared with the original news, so that a changed name or number is caught.
4. **It reads the script aloud,** slowly. Every bulletin starts by saying that a computer is speaking.
5. **The phone rings.** The listener hears the bulletin, then talks after the beep.
6. **The family hears the reply,** with the words written out and an English translation. _(Not tried on a real call yet)_

## Sarvam in each step

| Step                                         | Sarvam model or service                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Sort messages into news, sensitive and other | Prism (`sarvam-prism`)                                                                               |
| Describe the news in plain English           | Sarvam-105B (`sarvam-105b`)                                                                          |
| Describe photos                              | Gemma 4 (`gemma4`), through Sarvam's chat API                                                        |
| Read certificates and invitations            | Document AI                                                                                          |
| Tidy up a relative's voice note              | Dictate, with Saaras as the backup                                                                   |
| Turn the news into a casual script           | Mayura (`mayura:v1`)                                                                                 |
| Repair a script that can't be spoken well    | Sarvam-105B                                                                                          |
| Check the script against the news            | Mayura translates it back, then Prism compares the two                                               |
| Read the script aloud                        | Bulbul (`bulbul:v4-flash`) at 0.8 speed                                                              |
| Write down the listener's reply              | Saaras (`saaras:v4`)                                                                                 |
| Translate the reply into English             | Mayura                                                                                               |

## How well the filter does

These are scores on made-up chats, with one or two runs each. They are not proof of how it does with a real family.

| Sample                                | Sorted correctly | Private messages read out |
| ------------------------------------- | ---------------- | ------------------------- |
| Telugu, 22 messages                   | 21               | 0                         |
| The other nine languages, 45 messages | 45               | 0                         |

An earlier version got 41 or 42 of the 45. If real news is skipped, there is a "Read this out" button under Messages. The wording has changed since these scores, to join follow-ups, and hasn't been scored again yet. Run the checks yourself with `npm run filter:check` and `npm run languages:check`, which use some Sarvam credit.

## Languages

Bulletins work in Telugu, Hindi, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi and Odia.

Each listener has their own language, so one family's news can go out in several.

The website and the family page can also be read in all ten. Use the round button at the top of any page: it opens into a ring of languages, and the choice is remembered on that device. The words are in `src/words`, one file per language, with each phrase on the same line in every file. Emails and the bot's own messages are still in English.

## Privacy and care

- Only people who agreed can be called. For now, they must also be on a short list of test numbers.
- At most three calls per family a day, ten from the whole site, and none from 9 PM to 9 AM India time. For a demo, our own test phones can be let off the hours, but only when someone presses Call.
- A cloned voice is only ever used for the one family it belongs to. Everyone else hears a stock voice.
- Each family can only open its own messages, photos and recordings. The database enforces this, not only the website.
- Everything travels encrypted, and is encrypted again before it is stored (AES-256-GCM, with a key for each family made from `DATA_KEY`). The database never sees the key. Sign-in emails, app IDs, support tickets, dates and counts aren't locked this way.
- For now, whoever runs the server holds that key. The plan is a key vault that the team can't open. `src/vault.ts` is the one place to change.
- The person who created a family can delete everything.
- What a family shares is sent to Sarvam to be read. The website says so before anyone joins.
- Each person, and the whole site, has a daily spending limit.
- Sign-in codes are limited for each email, each visitor's address and the whole site.
- Phone numbers, messages and keys are never logged.

## What it will cost

**Free during the hackathon. Plans coming soon.** Nobody is charged, and nothing stops. The Billing and plan page in Settings shows what is planned:

- **₹99 for 30 days,** for the whole family. It covers the servers and the phone number. Nothing renews by itself, so there is nothing to cancel.
- **Credits for what is used:** ₹4 for a bulletin in each language, ₹6 for each minute of a call, and ₹1 for a reply written out in English. A call nobody picks up is free.
- **A free start:** 30 days and ₹35 of credits, once for each person who starts a family.
- **No surprises:** families pick the days, see an estimate for the month, and can set a limit. When credits run out, calls pause and nobody owes money.

The charging is built and tested behind `CHARGE_FAMILIES`, which is off. Payments go through Razorpay's own page, and only its test keys are accepted for now. No payment has been tried with a real Razorpay account yet.

## Run it on your computer

You need Node 22.18 or newer, and a Sarvam API key.

1. `npm install`
2. Copy `.env.example` to `.env` and fill in `SARVAM_API_KEY`.
3. `npm run dev`, then open http://localhost:3001.

This needs no other accounts. Your data stays in `private/`, sign-in codes are printed in the terminal, and calling is off.

`npm test` and `npm run typecheck` check the code. They don't use the API key.

## Put it online

1. **Make a Supabase project.** Fill in the Supabase and database lines in `.env`. Each one says where to find it.
2. **Choose how people sign in,** in Supabase under Authentication. Once Google is on, it is the only way in. Emailed codes are for when it is off.
   - Google: add a Google client, and allow `PUBLIC_URL/auth/callback` as a redirect URL.
   - Email code: connect an email service, and put `{{ .Token }}` in the "Confirm signup" and "Magic Link" emails.
3. **Set `APP_SECRET`** to at least 32 random characters, and `PUBLIC_URL` to the site's https address. Set `DATA_KEY` to another random one, and keep a copy somewhere safe, because nothing stored can be read without it. Set `CONTACT_EMAIL` to an address the privacy page can show. The live site won't start without them. If the host sits between visitors and the site, set `VISITOR_IP_HEADER` too.
4. **Run the `Dockerfile`** on a host, as one copy, with the same settings. It sets up the database when it starts.
5. **Open `/health`.** It should say `ok`.

Use a host that never sleeps if you want automatic calls. Calls, Telegram and WhatsApp messages each stay off until their lines in `.env.example` are filled in. `npm run connections:check` says whether the details for Twilio, Telegram and WhatsApp work. `CALL_SERVICE` picks who places the calls, Vobiz or Twilio.

## What it's built with

One TypeScript server on Node, with no framework and no build step. Postgres, sign-in and private files are on Supabase. `pg` is the only package it needs to run.

| Folder                 | What's in it                             |
| ---------------------- | ---------------------------------------- |
| `src/`                 | The server and the web pages             |
| `supabase/migrations/` | The database, and who can see what       |
| `public/`              | Fonts, logos and the made-up samples     |
| `samples/`             | Made-up chats for scoring the filter     |
| `scripts/`             | Local website, database setup and checks |
| `test/`                | Automated tests                          |

All the families, names and messages in this repo are made up.

## What's next

- Hear a real reply on a real call.
- Ask native speakers to listen to every language, and to read the website in it.
- Try photos and voice notes on WhatsApp with a real account, and send a spoken reply back to a Telegram group.
