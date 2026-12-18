import { describe, expect, it } from 'vitest';
import { validateSkillMcpContent } from './skill-mcp-validation';

const skill = (yaml: string, body = '') => `---\n${yaml}\n---\n${body}`;
const validYaml = 'name: demo\ndescription: Demo skill';

describe('Skill MCP content validation', () => {
  it.each([
    ['body only', /must start/],
    ['---\nname: demo\n---suffix', /closing/],
    ['---\nname: demo\n---\rbody', /closing/],
    ['---\n---', /mapping/],
    [skill('- name: demo'), /mapping/],
    [skill('2026-01-01'), /mapping/],
    [skill('name: demo\ndescription: Unquoted: colon'), /not valid YAML/],
    [skill('name: demo\nname: duplicate\ndescription: Demo'), /not valid YAML/],
    [skill('nested: {name: demo, description: Demo}'), /name must be a non-empty string/],
    [skill('name: 42\ndescription: Demo'), /name must be a non-empty string/],
    [skill('name: " "\ndescription: Demo'), /name must be a non-empty string/],
    [skill('name: "demo\\n"\ndescription: Demo'), /kebab-case/],
    [skill('name: demo--name\ndescription: Demo'), /kebab-case/],
    [skill('name: demo\ndescription: true'), /description must be a non-empty string/],
    [skill('name: demo\ndescription: " "'), /description must be a non-empty string/],
  ])('rejects invalid frontmatter %j', (content, error) => {
    expect(() => validateSkillMcpContent(content)).toThrow(error);
  });

  it('uses YAML semantics for identity and accepts CRLF, comments and block descriptions', () => {
    const content = skill('"name": "demo" # comment\ndescription: >-\n  Multi-line\n  description').replaceAll('\n', '\r\n');
    expect(validateSkillMcpContent(content)).toEqual({ name: 'demo', warnings: [] });
    expect(validateSkillMcpContent(`---\n{${validYaml.replace('\n', ', ')}}\n---`)).toEqual({ name: 'demo', warnings: [] });
  });

  it('reports advisory warnings without exposing submitted text', () => {
    const name = 'n'.repeat(65);
    const description = `[TODO: private placeholder] <${'d'.repeat(1024)}>`;
    expect(validateSkillMcpContent(skill(`name: ${name}\ndescription: "${description}"\nprivate-field: secret`))).toEqual({
      name,
      warnings: [
        'Codex compatibility: name exceeds 64 characters.',
        'Codex compatibility: description exceeds 1024 characters.',
        'Codex compatibility: description contains angle brackets.',
        'Codex compatibility: frontmatter contains fields outside name, description, license, allowed-tools, and metadata.',
        'Skill template still contains a [TODO: …] placeholder.',
      ],
    });
  });

  it('accepts the advisory limits and supported fields', () => {
    const yaml = `name: ${'n'.repeat(64)}\ndescription: "${'🌱'.repeat(1024)}"\nlicense: MIT\nallowed-tools: []\nmetadata: {}`;
    expect(validateSkillMcpContent(skill(yaml)).warnings).toEqual([]);
  });

  it('only flags standalone body TODOs outside fenced examples', () => {
    const examples = [
      'Example [TODO: inline]', '[TODO: label](#reference)', '  ````md',
      '[TODO: example]', '```', '[TODO: shorter marker did not close]', '````',
      '~~~markdown', '[TODO: tilde example]', '~~~ trailing text', '[TODO: still inside]', '~~~~',
    ].join('\r\n');
    expect(validateSkillMcpContent(skill(validYaml, examples)).warnings).toEqual([]);
    expect(validateSkillMcpContent(skill(validYaml, examples + '\n  [TODO: finish instructions]  ')).warnings)
      .toEqual(['Skill template still contains a [TODO: …] placeholder.']);
  });
});
