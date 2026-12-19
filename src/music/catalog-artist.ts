import { foldText } from "./plain-text.ts";

/** Same spelling rules as MusicBrainz artist pick (`readCatalogArtist`). */
export function catalogArtistsMatch(asked: string, named: string): boolean {
  const left = foldText(asked).trim();
  const right = foldText(named).trim();
  const leftAlnum = left.replace(/[^a-z0-9]/g, "");
  const rightAlnum = right.replace(/[^a-z0-9]/g, "");
  if (leftAlnum.length === 0 && rightAlnum.length === 0) return left === right;
  if (leftAlnum.length === 0 || rightAlnum.length === 0) return false;

  const leftKey = left.replaceAll(".", "").replaceAll("-", "").replaceAll("/", "");
  const rightKey = right.replaceAll(".", "").replaceAll("-", "").replaceAll("/", "");
  if (leftKey.length === 0 || rightKey.length === 0) return false;
  if (rightAlnum.length > leftAlnum.length && rightAlnum.startsWith(leftAlnum)) return false;
  if (leftAlnum.length > rightAlnum.length && leftAlnum.startsWith(rightAlnum)) return false;
  if (catalogArtistNearCollision(left, right)) return false;
  return leftKey === rightKey;
}

function catalogArtistNearCollision(left: string, right: string): boolean {
  if (dotBetweenLetterAndDigit(left) !== dotBetweenLetterAndDigit(right)) return true;
  const compact = (value: string) => value.replace(/\s/g, "");
  const leftTwoDot = /^[a-z]\.[a-z]$/.test(compact(left));
  const rightTwoDot = /^[a-z]\.[a-z]$/.test(compact(right));
  const leftTwo = /^[a-z]{2}$/.test(compact(left));
  const rightTwo = /^[a-z]{2}$/.test(compact(right));
  return (leftTwoDot && rightTwo) || (rightTwoDot && leftTwo);
}

function dotBetweenLetterAndDigit(value: string): boolean {
  return /(?<=[a-z])\.(?=\d)/.test(value);
}