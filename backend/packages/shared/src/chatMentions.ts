/** A chat message's item mention: the Markdown link `[@Title](alldots://items/<itemId>)`. */
// A title holds no bracket, as the clients drop them; that also keeps the match linear on text full of `[@`.
const MENTION_LINK = /\[@([^[\]\n]*)\]\(alldots:\/\/items\/[0-9a-fA-F-]{36}\)/g;

/** A message's text as a title or a preview reads it: each mention is `@Title`. */
export function plainMentions(text: string): string {
  return text.replace(MENTION_LINK, (_link, title: string) => `@${title}`);
}
