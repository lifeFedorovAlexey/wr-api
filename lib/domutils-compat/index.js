// Cheerio 1.2 and css-select 5 use the DOM predicates that moved to
// domhandler. Keep traversal and serialization on the maintained domutils.
export * from "domutils";
export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";
