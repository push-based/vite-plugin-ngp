import {expect, test} from 'vitest';
import {Card} from './card';

test("the card's inline SCSS is compiled, with its partial's color", () => {
  const styles: string[] = (Card as unknown as {ɵcmp: {styles: string[]}}).ɵcmp.styles;
  expect(/\.title\[_ngcontent-%COMP%\]\s*\{\s*color: (#[0-9a-f]{6});/.exec(styles.join('\n'))?.[1]).toBe('#0ea5e9');
});
