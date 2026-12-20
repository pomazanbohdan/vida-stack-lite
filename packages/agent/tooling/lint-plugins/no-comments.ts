export interface CommentLocation {
  line: number;
  column: number;
}

export interface CommentSourceLocation {
  start: CommentLocation;
  end: CommentLocation;
}

export interface CommentSource {
  getAllComments(): Array<{ type: string; loc: CommentSourceLocation }>;
}

export interface RuleContext {
  sourceCode: CommentSource;
  report(diagnostic: { loc: CommentSourceLocation; messageId: string }): void;
}

export interface VisitorObject {
  Program(): void;
}

export interface RuleMeta {
  type: 'problem';
  docs: { description: string };
  messages: Record<string, string>;
  schema: unknown[];
}

export interface Rule {
  meta: RuleMeta;
  create(context: RuleContext): VisitorObject;
}

export interface Plugin {
  meta: { name: string };
  rules: Record<string, Rule>;
}

const noCommentsRule: Rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow all comments.' },
    messages: { forbidden: 'Comments are forbidden; make the code self-describing.' },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === 'Shebang') continue;
          context.report({ loc: comment.loc, messageId: 'forbidden' });
        }
      },
    };
  },
};

const plugin: Plugin = {
  meta: { name: 'repo' },
  rules: { 'no-comments': noCommentsRule },
};

export default plugin;
