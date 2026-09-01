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
    expect(readStateLiteral($, 'shareLabel')).toEqual({
      scriptIndex: 0,
      literal: 'Share this card',
      value: 'Share this card',
    });
  });

  it('returns the raw source literal and the decoded value for an escaped apostrophe', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { msg: 'It\\'s here' };
}
        </script>
      </body></html>
    `);
    expect(readStateLiteral($, 'msg')).toEqual({
      scriptIndex: 0,
      literal: "It\\'s here",
      value: "It's here",
    });
  });

  it('reads a double-quoted literal with no escapes identically as literal and value', () => {
    const $ = cheerio.load(`
      <html><body>
        <script type="text/x-dc">
class Component extends DCLogic {
  state = { msg: "hello" };
}
        </script>
      </body></html>
    `);
    expect(readStateLiteral($, 'msg')).toEqual({ scriptIndex: 0, literal: 'hello', value: 'hello' });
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

import { tagStateBoundText } from '../../src/services/stateBindingService';

describe('tagStateBoundText', () => {
  const goldenHtml = `<html><body>
    <x-dc>
      <button type="button" onclick="{{ share }}">
        {{ shareLabel }}
      </button>
    </x-dc>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { clock: '', shareLabel: 'Share this card' };
  renderVals() {
    return {
      clock: this.state.clock,
      shareLabel: this.state.shareLabel,
      share: async () => {
        this.setState({ shareLabel: 'Link copied' });
        setTimeout(() => this.setState({ shareLabel: 'Share this card' }), 2000);
      }
    };
  }
}
    </script>
  </body></html>`;

  it('tags the element rendering a plain-string state default', () => {
    const $ = cheerio.load(tagStateBoundText(goldenHtml));
    const button = $('button');
    expect(button.attr('data-edit')).toBe('dynamic.share-label');
    expect(button.attr('data-edit-state')).toBe('shareLabel');
  });

  it('does not modify the script content or the placeholder text', () => {
    const result = tagStateBoundText(goldenHtml);
    expect(result).toContain("shareLabel: 'Share this card'");
    expect(result).toContain('{{ shareLabel }}');
  });

  it('skips a state key whose default is a computed expression, not a literal', () => {
    const html = `<html><body>
      <span>{{ telegramUrl }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { telegramUrl: 'https://t.me/' + 'x' };
  renderVals() {
    return { telegramUrl: this.state.telegramUrl };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a key that renderVals does not pass through unchanged', () => {
    const html = `<html><body>
      <span>{{ label }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.sharing ? 'A' : 'B' };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a key whose placeholder appears more than once in the body', () => {
    const html = `<html><body>
      <span>{{ label }}</span>
      <span>{{ label }}</span>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips an element nested inside a custom element', () => {
    const html = `<html><body>
      <x-widget><span>{{ label }}</span></x-widget>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a foreign custom element nested inside the trusted <x-dc> wrapper', () => {
    const html = `<html><body>
      <x-dc><x-import><span>{{ label }}</span></x-import></x-dc>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { label: 'Default' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a key declared in two scripts, which readStateLiteral would later refuse as ambiguous', () => {
    const html = `<html><body>
      <span>{{ label }}</span>
      <script type="text/x-dc">
class A extends DCLogic {
  state = { label: 'X' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
      <script type="text/x-dc">
class B extends DCLogic {
  state = { label: 'Y' };
  renderVals() {
    return { label: this.state.label };
  }
}
      </script>
    </body></html>`;
    expect(tagStateBoundText(html)).not.toContain('data-edit=');
  });

  it('skips a state key whose default is an empty string (runtime-computed, not editable)', () => {
    const html = `<html><body>
      <span id="clock">{{ clock }}</span>
      <button>{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { clock: '', shareLabel: 'Share this card' };
  renderVals() {
    return {
      clock: this.state.clock,
      shareLabel: this.state.shareLabel,
    };
  }
}
      </script>
    </body></html>`;
    const $ = cheerio.load(tagStateBoundText(html));
    expect($('#clock').attr('data-edit')).toBeUndefined();
    expect($('#clock').attr('data-edit-state')).toBeUndefined();
    expect($('button').attr('data-edit')).toBe('dynamic.share-label');
    expect($('button').attr('data-edit-state')).toBe('shareLabel');
  });

  it('appends a numeric suffix when the generated key collides with an existing data-edit', () => {
    const html = `<html><body>
      <h1 data-edit="dynamic.share-label">Already used</h1>
      <button>{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
      </script>
    </body></html>`;
    const $ = cheerio.load(tagStateBoundText(html));
    expect($('button').attr('data-edit')).toBe('dynamic.share-label-2');
  });
});
