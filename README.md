# kushalama

**The family chat, for the one who can't read it.**

Kushalama turns a family's news into a short, simple phone call in a grandparent's own language. They can talk back after the beep, and the family gets to hear them.

_Kushalama?_ (కుశలమా?) is Telugu for "Are you well?"

Made for the Sarvam Year-End Hackathon 2026, in the track "Call Family More".

## The problem

Family news now lives in group chats. A grandparent who can't read them, or who has a phone with buttons, misses it. Someone has to remember to ring and pass it on, and the small things get lost between the good mornings and the forwards.

They don't need another app. They need the phone to ring.

Kushalama doesn't replace ringing them yourself. It gives everyone something to talk about when they do.

## What works today

Every feature has a label that says how far it has got.

| Feature                    | Status           | Notes                                                                  |
| -------------------------- | ---------------- | ---------------------------------------------------------------------- |
| News filter                | **Working**      | Picks out real news, and holds anything sensitive for a person         |
| Telugu script and voice    | **Working**      | Casual, spoken Telugu, read aloud slowly                               |
| Photos                     | **Working**      | Describes a photo, and reads the words on certificates and invitations |
| Sample family              | **Working**      | Open `/sample`. No sign-in needed                                      |
| WhatsApp chat upload       | **Working**      | Tried with sample chats, not yet with a real family's                  |
| Nine more languages        | **Being tested** | See [Languages](#languages)                                            |
| Phone calls                | **Being tested** | Built, but no real phone has been called yet                           |
| Spoken replies             | **Being tested** | Built, but not tried on a real call yet                                |
| Voice notes                | **Being tested** | Built, but not tried with a real family's voice notes yet              |
| Telegram groups            | **Being tested** | Built, but not tried in a real group yet                               |
| Instagram reels            | **Being tested** | Built, but not tried with a real account yet                           |
| Texting us on WhatsApp     | **Being tested** | Built, but not tried with a real number yet                            |

**Calls, Telegram, Instagram and texting on WhatsApp have not been tested for real yet.**

## How it works

1. **The family shares news.** They send a message or a photo on the website, or one person uploads the family group's exported WhatsApp chat. The export is opened in the browser, so its photos and videos never leave the phone. They can also text Kushalama's own WhatsApp number, one to one, and send news, photos, voice notes or an exported chat there. _(Being tested)_
2. **Kushalama finds what matters.** Greetings, forwards and chores are skipped. Illness, death and "don't tell her" wait for someone in the family to decide.
3. **It writes a short script** in the listener's language, the way people talk at home. The script is translated back and compared with the original news, so that a changed name or number is caught.
4. **It reads the script aloud,** slowly. Every bulletin starts by saying that a computer is speaking.
5. **The phone rings.** The listener hears the bulletin, then talks after the beep. _(Being tested)_
6. **The family hears the reply,** with the words written out and an English translation. _(Being tested)_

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
| Describe an Instagram reel                   | Gemma 4 for a few frames, Saaras for the speech, Sarvam-105B for the sentence, and Prism to check it |

## How well the filter does

These are scores on made-up chats, with one or two runs each. They are not proof of how it does with a real family.

| Sample                                | Sorted correctly | Private messages read out |
| ------------------------------------- | ---------------- | ------------------------- |
| Telugu, 22 messages                   | 21               | 0                         |
| The other nine languages, 45 messages | 45               | 0                         |

An earlier version got 41 or 42 of the 45. If real news is skipped, there is a "Read this out" button. Run the checks yourself with `npm run filter:check` and `npm run languages:check`, which use some Sarvam credit.

## Languages

Telugu works today. Nine more languages are built in and being checked with native speakers.

| Language                                                                    | Status           |
| --------------------------------------------------------------------------- | ---------------- |
| Telugu                                                                      | **Working**      |
| Hindi, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi, Odia | **Being tested** |

Each listener has their own language, so one family's news can go out in several.

## Privacy and care

- Only people who agreed can be called. While calls are being tested, they must also be on a short list of test numbers.
- At most three calls per family a day, ten from the whole site, and none from 9 PM to 9 AM India time.
- A cloned voice is only ever used for the one family it belongs to. Everyone else hears a stock voice.
- Each family can only open its own messages, photos and recordings. The database enforces this, not only the website.
- The person who created a family can delete everything.
- What a family shares is sent to Sarvam to be read. The website says so before anyone joins.
- Each person, and the whole site, has a daily spending limit.
- Sign-in codes are limited for each email, each visitor's address and the whole site.
- Phone numbers, messages and keys are never logged.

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
3. **Set `APP_SECRET`** to at least 32 random characters, and `PUBLIC_URL` to the site's https address. Set `CONTACT_EMAIL` to an address the privacy page can show. The live site won't start without them. If the host sits between visitors and the site, set `VISITOR_IP_HEADER` too.
4. **Run the `Dockerfile`** on a host, as one copy, with the same settings. It sets up the database when it starts.
5. **Open `/health`.** It should say `ok`.

Use a host that never sleeps if you want automatic calls. Calls, Telegram, Instagram and WhatsApp messages each stay off until their lines in `.env.example` are filled in. `npm run connections:check` says whether the details for Twilio and the last three work. `CALL_SERVICE` picks who places the calls, Vobiz or Twilio.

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

- Ring a real phone, and hear a real reply.
- Finish checking the nine languages with native speakers.
- Try Telegram, Instagram and WhatsApp messages with real accounts.
