export interface Message {
  id: string;
  from: string;
  /** Typed text, a voice note transcript, or a photo caption plus description. */
  text: string;
  /** Someone said this is news, so it can't be skipped. */
  wanted?: boolean;
}

export interface NewsItem {
  messageIds: string[];
  /** One plain English sentence containing only facts from the messages. */
  summary: string;
  /** The only listener it is for. Leave out or null for everyone. */
  listenerId?: string | null;
}

export interface FilterResult {
  /** Safe to read out, most important first. */
  news: NewsItem[];
  /** Real news a person should deliver, such as illness, death or a kept secret. */
  held: NewsItem[];
}
