/** A chat message's item mention: the Markdown link `[@Title](alldots://items/<itemId>)`. */
const MENTION_LINK = /\[@((?:\\.|[^\]\\])*)\]\(alldots:\/\/items\/[0-9a-fA-F-]{36}\)/g;

/** A message's text as a title or a preview reads it: each mention is `@Title`. */
export function plainMentions(text: string): string {
  return text.replace(MENTION_LINK, (_link, title: string) => `@${title.replace(/\\(.)/g, "$1")}`);
}
