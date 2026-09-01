import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { readStateLiteral } from '../../src/services/stateBindingService';

const DC_SCRIPT = `
class Component extends DCLogic {
  state = { clock: '', shareLabel: 'Share this card' };
  renderVals() {
    return {
      clock: this.state.clock,
      shareLabel: this.state.shareLabel,
    };
  }
}
`;

function loadFixture(scriptBody: string) {
  return cheerio.load(`
    <html><body>
      <x-dc><button>{{ shareLabel }}</button></x-dc>
      <script type="text/x-dc">${scriptBody}</script>
    </body></html>
  `);
}

describe('readStateLiteral', () => {
  it('finds the literal default for a state key inside a DCLogic script', () => {
    const $ = loadFixture(DC_SCRIPT);
    expect(readStateLiteral($, 'shareLabel')).toEqual({ scriptIndex: 0, literal: 'Share this card' });
  });

  it('returns null when the key is not present in any state object', () => {
    const $ = loadFixture(DC_SCRIPT);
    expect(readStateLiteral($, 'missingKey')).toBeNull();
  });

  it('returns null when the key appears in more than one DCLogic script (ambiguous)', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">class A extends DCLogic { state = { label: 'One' }; }</script>
        <script type="text/x-dc">class B extends DCLogic { state = { label: 'Two' }; }</script>
      </body></html>
    `);
    expect(readStateLiteral($, 'label')).toBeNull();
  });

  it('ignores a script tag that is not a DCLogic component', () => {
    const $ = cheerio.load(`
      <html><body>
        <script>const state = { shareLabel: 'Not DCLogic' };</script>
      </body></html>
    `);
    expect(readStateLiteral($, 'shareLabel')).toBeNull();
  });

  it('does not match a state value that is a computed expression, not a plain literal', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { telegramUrl: 'https://t.me/' + 'x' };
}
        </script>
      </body></html>
    `);
    expect(readStateLiteral($, 'telegramUrl')).toBeNull();
  });
});
