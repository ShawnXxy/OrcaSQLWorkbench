import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, posix, relative, resolve, sep } from 'node:path';

const DRIVER_REGISTRY = 'entry/src/main/ets/infrastructure/driver/DriverRegistry.ets';
const RESULT_PANE = 'entry/src/main/ets/features/sql-editor/components/ResultPane.ets';
const CODE_EDITOR_HOST = 'entry/src/main/ets/features/sql-editor/components/CodeEditorHost.ets';
const SQL_WORKSPACE = 'entry/src/main/ets/features/sql-editor/components/SqlWorkspace.ets';
const SQL_EDITOR_CONTEXT = 'entry/src/main/ets/features/sql-editor/model/SqlEditorContext.ets';
const ENGINE_WORKER = 'entry/src/main/ets/workers/engine.worker.ets';
const MENU_BAR = 'entry/src/main/ets/app/shell/MenuBar.ets';
const SERVER_METRICS_PANE =
  'entry/src/main/ets/features/server-metrics/components/ServerMetricsPane.ets';
const RETIRED_SOURCE_DIRS = [
  'entry/src/main/ets/pages',
  'entry/src/main/ets/dialog',
  'entry/src/main/ets/viewmodel'
];
const MYSQL_SQL = /\b(?:KILL\s+QUERY|SHOW\s+(?:DATABASES|FULL\s+TABLES|CREATE|INDEXES?|TRIGGERS?|EVENTS?|PROCEDURE|FUNCTION)|(?:FROM|JOIN)\s+(?:information_schema(?:\.|\b)|mysql\.|performance_schema(?:\.|\b)))/i;
const REGEX_PREFIX_KEYWORDS = new Set([
  'await', 'case', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of', 'return',
  'throw', 'typeof', 'void', 'yield'
]);
const CONTROL_CONDITION_KEYWORDS = new Set(['for', 'if', 'switch', 'while', 'with']);
const BLOCK_PREFIX_KEYWORDS = new Set([
  'catch', 'class', 'do', 'else', 'enum', 'finally', 'interface', 'namespace', 'struct', 'try'
]);

function codeOnly(source) {
  const masked = source.split('');

  function blank(index) {
    if (source[index] !== '\n' && source[index] !== '\r') masked[index] = ' ';
  }

  function maskQuoted(index, quote) {
    blank(index);
    index++;
    while (index < source.length) {
      const current = source[index];
      blank(index);
      index++;
      if (current === '\\' && index < source.length) {
        blank(index);
        index++;
      } else if (current === quote) {
        break;
      }
    }
    return index;
  }

  function maskLineComment(index) {
    blank(index);
    blank(index + 1);
    index += 2;
    while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
      blank(index);
      index++;
    }
    return index;
  }

  function maskBlockComment(index) {
    blank(index);
    blank(index + 1);
    index += 2;
    while (index < source.length) {
      if (source[index] === '*' && source[index + 1] === '/') {
        blank(index);
        blank(index + 1);
        return index + 2;
      }
      blank(index);
      index++;
    }
    return index;
  }

  function maskRegex(index) {
    let inCharacterClass = false;
    blank(index);
    index++;
    while (index < source.length) {
      const current = source[index];
      if (current === '\n' || current === '\r') return index;
      if (current === '\\') {
        blank(index);
        index++;
        if (index < source.length) {
          blank(index);
          index++;
        }
      } else if (current === '[') {
        inCharacterClass = true;
        blank(index);
        index++;
      } else if (current === ']') {
        inCharacterClass = false;
        blank(index);
        index++;
      } else if (current === '/' && !inCharacterClass) {
        blank(index);
        index++;
        while (index < source.length && /[A-Za-z]/.test(source[index])) {
          blank(index);
          index++;
        }
        return index;
      } else {
        blank(index);
        index++;
      }
    }
    return index;
  }

  function maskTypeLiteral(index) {
    let depth = 0;
    while (index < source.length) {
      const current = source[index];
      if (current === '\'' || current === '"') {
        index = maskQuoted(index, current);
      } else if (current === '/' && source[index + 1] === '/') {
        index = maskLineComment(index);
      } else if (current === '/' && source[index + 1] === '*') {
        index = maskBlockComment(index);
      } else {
        blank(index);
        index++;
        if (current === '{') {
          depth++;
        } else if (current === '}') {
          depth--;
          if (depth === 0) return index;
        }
      }
    }
    return index;
  }

  function maskTemplate(index) {
    blank(index);
    index++;
    while (index < source.length) {
      if (source[index] === '\\') {
        blank(index);
        index++;
        if (index < source.length) {
          blank(index);
          index++;
        }
      } else if (source[index] === '`') {
        blank(index);
        return index + 1;
      } else if (source[index] === '$' && source[index + 1] === '{') {
        blank(index);
        blank(index + 1);
        index = scanCode(index + 2, 1);
      } else {
        blank(index);
        index++;
      }
    }
    return index;
  }

  function scanCode(index, templateBraceDepth) {
    let braceDepth = templateBraceDepth;
    let canStartRegex = true;
    let pendingControlParenthesis = false;
    let pendingStatementBlock = false;
    let pendingReturnTypeBlock = false;
    let returnTypeTokenSeen = false;
    let afterPropertyAccess = false;
    let statementStart = true;
    let lastClosedParenthesis = false;
    let blockTypeArgumentDepth = 0;
    let pendingJump = false;
    let labelCandidate = false;
    const controlParentheses = [];
    const blockBraces = [];
    while (index < source.length) {
      const current = source[index];
      if (/\s/.test(current)) {
        if ((current === '\n' || current === '\r') && pendingJump) {
          canStartRegex = true;
          pendingJump = false;
          pendingControlParenthesis = false;
          pendingStatementBlock = false;
          statementStart = true;
          lastClosedParenthesis = false;
        }
        index++;
      } else if (current === '\'' || current === '"') {
        labelCandidate = false;
        index = maskQuoted(index, current);
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '`') {
        labelCandidate = false;
        index = maskTemplate(index);
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '/' && source[index + 1] === '/') {
        index = maskLineComment(index);
      } else if (current === '/' && source[index + 1] === '*') {
        const commentStart = index;
        index = maskBlockComment(index);
        if (pendingJump && /[\r\n]/.test(source.slice(commentStart, index))) {
          canStartRegex = true;
          pendingJump = false;
          pendingControlParenthesis = false;
          pendingStatementBlock = false;
          statementStart = true;
          lastClosedParenthesis = false;
        }
      } else if (current === '/' && canStartRegex) {
        labelCandidate = false;
        index = maskRegex(index);
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '/') {
        labelCandidate = false;
        index += source[index + 1] === '=' ? 2 : 1;
        canStartRegex = true;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '(') {
        labelCandidate = false;
        controlParentheses.push(pendingControlParenthesis);
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
        canStartRegex = true;
        index++;
      } else if (current === ')') {
        labelCandidate = false;
        const closedControl = controlParentheses.pop() ?? false;
        canStartRegex = closedControl;
        pendingControlParenthesis = false;
        pendingStatementBlock = closedControl;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = closedControl;
        lastClosedParenthesis = true;
        index++;
      } else if (current === '{') {
        labelCandidate = false;
        if (pendingReturnTypeBlock && !returnTypeTokenSeen) {
          index = maskTypeLiteral(index);
          canStartRegex = false;
          pendingControlParenthesis = false;
          pendingStatementBlock = false;
          returnTypeTokenSeen = true;
          afterPropertyAccess = false;
          statementStart = false;
          lastClosedParenthesis = false;
          continue;
        }
        const isBlock = pendingStatementBlock || statementStart || lastClosedParenthesis ||
          (pendingReturnTypeBlock && returnTypeTokenSeen);
        blockBraces.push(isBlock);
        blockTypeArgumentDepth = 0;
        if (braceDepth > 0) braceDepth++;
        index++;
        canStartRegex = true;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = isBlock;
        lastClosedParenthesis = false;
      } else if (current === '}') {
        labelCandidate = false;
        if (braceDepth === 1) {
          blank(index);
          return index + 1;
        }
        if (braceDepth > 1) braceDepth--;
        const closedBlock = blockBraces.pop() ?? true;
        index++;
        canStartRegex = closedBlock;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = closedBlock;
        lastClosedParenthesis = false;
      } else if (/[A-Za-z_$]/.test(current)) {
        const startsAtStatement = statementStart && !afterPropertyAccess && !pendingJump;
        const start = index;
        index++;
        while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) index++;
        const token = source.slice(start, index);
        if (!afterPropertyAccess && (token === 'break' || token === 'continue')) {
          labelCandidate = false;
          pendingJump = true;
          pendingControlParenthesis = false;
          pendingStatementBlock = false;
          canStartRegex = false;
          afterPropertyAccess = false;
          statementStart = false;
          lastClosedParenthesis = false;
        } else if (pendingJump) {
          labelCandidate = false;
          canStartRegex = false;
          afterPropertyAccess = false;
          statementStart = false;
          lastClosedParenthesis = false;
        } else {
          if (pendingControlParenthesis && token === 'await') {
            pendingControlParenthesis = true;
          } else {
            pendingControlParenthesis =
              !afterPropertyAccess && CONTROL_CONDITION_KEYWORDS.has(token);
          }
          if (BLOCK_PREFIX_KEYWORDS.has(token)) pendingStatementBlock = true;
          if (pendingReturnTypeBlock) returnTypeTokenSeen = true;
          canStartRegex = REGEX_PREFIX_KEYWORDS.has(token);
          afterPropertyAccess = false;
          statementStart = BLOCK_PREFIX_KEYWORDS.has(token);
          lastClosedParenthesis = false;
          labelCandidate = startsAtStatement;
        }
      } else if (/[0-9]/.test(current)) {
        labelCandidate = false;
        index++;
        while (index < source.length && /[A-Za-z0-9_.]/.test(source[index])) index++;
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        if (pendingReturnTypeBlock) returnTypeTokenSeen = true;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === ']') {
        labelCandidate = false;
        index++;
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '.') {
        labelCandidate = false;
        index++;
        canStartRegex = false;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        afterPropertyAccess = true;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if ((current === '+' || current === '-') && source[index + 1] === current) {
        labelCandidate = false;
        index += 2;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === '=' && source[index + 1] === '>') {
        labelCandidate = false;
        index += 2;
        canStartRegex = true;
        pendingControlParenthesis = false;
        pendingStatementBlock = true;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = true;
        lastClosedParenthesis = false;
      } else if (current === '[') {
        labelCandidate = false;
        index++;
        canStartRegex = true;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      } else if (current === ':') {
        const isLabel = labelCandidate;
        labelCandidate = false;
        index++;
        canStartRegex = true;
        pendingControlParenthesis = false;
        pendingStatementBlock = isLabel;
        pendingReturnTypeBlock = isLabel ? false : lastClosedParenthesis;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = isLabel;
        lastClosedParenthesis = false;
      } else if ('[,;=!?&|+-*%^~<>'.includes(current)) {
        labelCandidate = false;
        const wasInBlockTypeArguments = blockTypeArgumentDepth > 0;
        if (current === '<' && pendingStatementBlock &&
          startsTypeArguments(source, index, true, blockTypeArgumentDepth)) {
          blockTypeArgumentDepth++;
        } else if (current === '>' && blockTypeArgumentDepth > 0) {
          blockTypeArgumentDepth--;
        }
        index++;
        canStartRegex = true;
        pendingControlParenthesis = false;
        const preservesBlockDeclaration = pendingStatementBlock &&
          (wasInBlockTypeArguments || blockTypeArgumentDepth > 0 ||
            '<>,?&|'.includes(current));
        pendingStatementBlock = preservesBlockDeclaration;
        if (!preservesBlockDeclaration) blockTypeArgumentDepth = 0;
        if (current === ';') pendingJump = false;
        if (current === ';' || current === '=' || '+-*%^~'.includes(current)) {
          pendingReturnTypeBlock = false;
          returnTypeTokenSeen = false;
        }
        afterPropertyAccess = false;
        statementStart = current === ';';
        lastClosedParenthesis = false;
      } else {
        labelCandidate = false;
        index++;
        pendingControlParenthesis = false;
        pendingStatementBlock = false;
        pendingReturnTypeBlock = false;
        returnTypeTokenSeen = false;
        afterPropertyAccess = false;
        statementStart = false;
        lastClosedParenthesis = false;
      }
    }
    return index;
  }

  scanCode(0, 0);
  return masked.join('');
}

function closingParenthesis(source, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < source.length; index++) {
    if (source[index] === '(') {
      depth++;
    } else if (source[index] === ')') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function previousIdentifier(source, index) {
  let end = index;
  while (end > 0 && /\s/.test(source[end - 1])) end--;
  if (source[end - 1] === '>') {
    let depth = 0;
    let cursor = end - 1;
    while (cursor >= 0) {
      if (source[cursor] === '>') {
        depth++;
      } else if (source[cursor] === '<') {
        depth--;
        if (depth === 0) {
          end = cursor;
          while (end > 0 && /\s/.test(source[end - 1])) end--;
          break;
        }
      }
      cursor--;
    }
  }
  let start = end;
  while (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1])) start--;
  if (start === end || !/[A-Za-z_$]/.test(source[start])) return null;
  let before = start - 1;
  while (before >= 0 && /\s/.test(source[before])) before--;
  return {
    name: source.slice(start, end),
    start: start,
    followsPropertyAccess: source[before] === '.'
  };
}

function parameterNames(source) {
  const names = [];
  let start = 0;
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  let typeArguments = 0;
  let inTypeAnnotation = false;

  function addParameter(end) {
    const match = /^\s*(?:\.\.\.\s*)?(?:(?:public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)\b/
      .exec(source.slice(start, end));
    if (match !== null) names.push(match[1]);
  }

  for (let index = 0; index < source.length; index++) {
    const current = source[index];
    if (current === '(') {
      parentheses++;
    } else if (current === ')') {
      parentheses--;
    } else if (current === '[') {
      brackets++;
    } else if (current === ']') {
      brackets--;
    } else if (current === '{') {
      braces++;
    } else if (current === '}') {
      braces--;
    } else if (current === ':' && parentheses === 0 && brackets === 0 &&
      braces === 0 && typeArguments === 0) {
      inTypeAnnotation = true;
    } else if (current === '=' && parentheses === 0 && brackets === 0 &&
      braces === 0 && typeArguments === 0) {
      inTypeAnnotation = false;
    } else if (current === '<' &&
      startsTypeArguments(source, index, inTypeAnnotation, typeArguments)) {
      typeArguments++;
    } else if (current === '>' && typeArguments > 0) {
      typeArguments--;
    } else if (current === ',' && parentheses === 0 && brackets === 0 &&
      braces === 0 && typeArguments === 0) {
      addParameter(index);
      start = index + 1;
      inTypeAnnotation = false;
    }
  }
  addParameter(source.length);
  return names;
}

function balancedTypeArgumentEnd(source, start) {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    if (source[index] === '<') {
      depth++;
    } else if (source[index] === '>') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function startsTypeArguments(source, index, inTypeAnnotation, currentDepth) {
  const end = balancedTypeArgumentEnd(source, index);
  if (end < 0) return false;
  if (currentDepth > 0 || inTypeAnnotation) return true;
  if (index === 0 || !/[A-Za-z0-9_$>\]]/.test(source[index - 1])) return false;
  let after = end + 1;
  while (after < source.length && /\s/.test(source[after])) after++;
  return after === source.length || '(.?[!,;:)]}'.includes(source[after]);
}

function declarationEnd(source, start) {
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  for (let index = start; index < source.length; index++) {
    const current = source[index];
    if (current === '(') {
      parentheses++;
    } else if (current === ')') {
      if (parentheses === 0 && brackets === 0 && braces === 0) return index;
      parentheses--;
    } else if (current === '[') {
      brackets++;
    } else if (current === ']') {
      brackets--;
    } else if (current === '{') {
      braces++;
    } else if (current === '}') {
      braces--;
    } else if (current === ';' && parentheses === 0 && brackets === 0 && braces === 0) {
      return index;
    } else if ((current === '\n' || current === '\r') &&
      parentheses === 0 && brackets === 0 && braces === 0) {
      let before = index - 1;
      while (before >= start && /\s/.test(source[before])) before--;
      let after = index + 1;
      while (after < source.length && /\s/.test(source[after])) after++;
      const previousContinues = before >= start &&
        '=,.:?+-*/%&|!<([{'.includes(source[before]);
      const nextContinues = after < source.length &&
        '.,?:+-*/%&|!<(['.includes(source[after]);
      if (!previousContinues && !nextContinues) return index;
    }
  }
  return source.length;
}

function declaratorSegments(source) {
  const segments = [];
  let start = 0;
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  let typeArguments = 0;
  let inTypeAnnotation = false;
  for (let index = 0; index < source.length; index++) {
    const current = source[index];
    if (current === '(') {
      parentheses++;
    } else if (current === ')') {
      parentheses--;
    } else if (current === '[') {
      brackets++;
    } else if (current === ']') {
      brackets--;
    } else if (current === '{') {
      braces++;
    } else if (current === '}') {
      braces--;
    } else if (current === ':' && parentheses === 0 && brackets === 0 &&
      braces === 0 && typeArguments === 0) {
      inTypeAnnotation = true;
    } else if (current === '=' && source[index + 1] !== '>' &&
      parentheses === 0 && brackets === 0 && braces === 0 && typeArguments === 0) {
      inTypeAnnotation = false;
    } else if (current === '<' &&
      startsTypeArguments(source, index, inTypeAnnotation, typeArguments)) {
      typeArguments++;
    } else if (current === '>' && typeArguments > 0) {
      typeArguments--;
    } else if (current === ',' && parentheses === 0 && brackets === 0 && braces === 0) {
      if (typeArguments === 0) {
        segments.push({ start: start, source: source.slice(start, index) });
        start = index + 1;
        inTypeAnnotation = false;
      }
    }
  }
  segments.push({ start: start, source: source.slice(start) });
  return segments;
}

function declaratorAssignment(source) {
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  for (let index = 0; index < source.length; index++) {
    const current = source[index];
    if (current === '(') {
      parentheses++;
    } else if (current === ')') {
      parentheses--;
    } else if (current === '[') {
      brackets++;
    } else if (current === ']') {
      brackets--;
    } else if (current === '{') {
      braces++;
    } else if (current === '}') {
      braces--;
    } else if (current === '=' && source[index + 1] !== '>' &&
      parentheses === 0 && brackets === 0 && braces === 0) {
      return index;
    }
  }
  return -1;
}

function unwrappedIdentifier(source) {
  let value = source.trim();
  while (value.startsWith('(')) {
    const end = closingParenthesis(value, 0);
    if (end !== value.length - 1) break;
    value = value.slice(1, end).trim();
  }
  return /^[A-Za-z_$][\w$]*$/.test(value) ? value : null;
}

function variableDeclarators(source) {
  const declarations = [];
  for (const statement of source.matchAll(/\b(const|let|var)\b/g)) {
    const bodyStart = (statement.index ?? 0) + statement[0].length;
    const bodyEnd = declarationEnd(source, bodyStart);
    const body = source.slice(bodyStart, bodyEnd);
    for (const segment of declaratorSegments(body)) {
      const assignment = declaratorAssignment(segment.source);
      const declarationSource =
        assignment < 0 ? segment.source : segment.source.slice(0, assignment);
      const name = /^\s*([A-Za-z_$][\w$]*)\b/.exec(declarationSource);
      if (name === null) continue;
      declarations.push({
        kind: statement[1],
        name: name[1],
        assigned: assignment < 0 ? null :
          unwrappedIdentifier(segment.source.slice(assignment + 1)),
        start: bodyStart + segment.start,
        assignmentStart: assignment < 0 ? -1 :
          bodyStart + segment.start + assignment
      });
    }
  }
  return declarations;
}

function delimiterRanges(source, openDelimiter, closeDelimiter) {
  const ranges = [];
  const opens = [];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === openDelimiter) {
      opens.push(index);
    } else if (source[index] === closeDelimiter) {
      const start = opens.pop();
      if (start !== undefined) ranges.push({ start: start, end: index });
    }
  }
  return ranges;
}

function receiverFollowsMemberAccess(source, index) {
  let before = index - 1;
  while (before >= 0 && /\s/.test(source[before])) before--;
  return source[before] === '.';
}

function arrowExpressionEnd(source, start) {
  let parentheses = 0;
  let brackets = 0;
  let braces = 0;
  for (let index = start; index < source.length; index++) {
    const current = source[index];
    if (current === '(') {
      parentheses++;
    } else if (current === ')') {
      if (parentheses === 0 && brackets === 0 && braces === 0) return index;
      parentheses--;
    } else if (current === '[') {
      brackets++;
    } else if (current === ']') {
      if (parentheses === 0 && brackets === 0 && braces === 0) return index;
      brackets--;
    } else if (current === '{') {
      braces++;
    } else if (current === '}') {
      if (parentheses === 0 && brackets === 0 && braces === 0) return index;
      braces--;
    } else if ((current === ';' || current === ',') &&
      parentheses === 0 && brackets === 0 && braces === 0) {
      return index;
    }
  }
  return source.length;
}

function skipWhitespace(source, start) {
  let index = start;
  while (index < source.length && /\s/.test(source[index])) index++;
  return index;
}

function hasKeyword(source, index, keyword) {
  return source.startsWith(keyword, index) &&
    !/[A-Za-z0-9_$]/.test(source[index - 1] ?? '') &&
    !/[A-Za-z0-9_$]/.test(source[index + keyword.length] ?? '');
}

function labeledStatementStart(source, start) {
  let index = skipWhitespace(source, start);
  if (!/[A-Za-z_$]/.test(source[index] ?? '')) return -1;
  index++;
  while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) index++;
  index = skipWhitespace(source, index);
  return source[index] === ':' ? index + 1 : -1;
}

function statementEnd(source, start, parenthesisEnds, braceEnds) {
  let index = skipWhitespace(source, start);
  if (source[index] === '{') return (braceEnds.get(index) ?? source.length) + 1;
  const labeled = labeledStatementStart(source, index);
  if (labeled >= 0) return statementEnd(source, labeled, parenthesisEnds, braceEnds);

  if (hasKeyword(source, index, 'if')) {
    let condition = skipWhitespace(source, index + 2);
    if (source[condition] !== '(') return source.length;
    const conditionEnd = parenthesisEnds.get(condition);
    if (conditionEnd === undefined) return source.length;
    let end = statementEnd(source, conditionEnd + 1, parenthesisEnds, braceEnds);
    const alternate = skipWhitespace(source, end);
    if (hasKeyword(source, alternate, 'else')) {
      end = statementEnd(source, alternate + 4, parenthesisEnds, braceEnds);
    }
    return end;
  }

  for (const keyword of ['for', 'switch', 'while', 'with']) {
    if (!hasKeyword(source, index, keyword)) continue;
    let condition = skipWhitespace(source, index + keyword.length);
    if (keyword === 'for' && hasKeyword(source, condition, 'await')) {
      condition = skipWhitespace(source, condition + 5);
    }
    if (source[condition] !== '(') return source.length;
    const conditionEnd = parenthesisEnds.get(condition);
    if (conditionEnd === undefined) return source.length;
    return statementEnd(source, conditionEnd + 1, parenthesisEnds, braceEnds);
  }

  if (hasKeyword(source, index, 'do')) {
    let end = statementEnd(source, index + 2, parenthesisEnds, braceEnds);
    const condition = skipWhitespace(source, end);
    if (!hasKeyword(source, condition, 'while')) return end;
    const open = skipWhitespace(source, condition + 5);
    const close = parenthesisEnds.get(open);
    if (source[open] !== '(' || close === undefined) return source.length;
    end = skipWhitespace(source, close + 1);
    return source[end] === ';' ? end + 1 : end;
  }

  if (hasKeyword(source, index, 'try')) {
    let end = statementEnd(source, index + 3, parenthesisEnds, braceEnds);
    let continuation = skipWhitespace(source, end);
    if (hasKeyword(source, continuation, 'catch')) {
      continuation = skipWhitespace(source, continuation + 5);
      if (source[continuation] === '(') {
        const close = parenthesisEnds.get(continuation);
        if (close === undefined) return source.length;
        continuation = close + 1;
      }
      end = statementEnd(source, continuation, parenthesisEnds, braceEnds);
      continuation = skipWhitespace(source, end);
    }
    if (hasKeyword(source, continuation, 'finally')) {
      end = statementEnd(source, continuation + 7, parenthesisEnds, braceEnds);
    }
    return end;
  }

  for (; index < source.length; index++) {
    if (source[index] === '(') {
      index = parenthesisEnds.get(index) ?? index;
    } else if (source[index] === '{') {
      index = braceEnds.get(index) ?? index;
    } else if (source[index] === ';') {
      return index + 1;
    }
  }
  return source.length;
}

function forLoopShadowEnd(code, index, parenthesisRanges, parenthesisEnds, braceEnds) {
  let loop = null;
  for (const range of parenthesisRanges) {
    if (range.start < index && index < range.end &&
      (loop === null || range.start > loop.start)) {
      loop = range;
    }
  }
  if (loop === null) return null;
  let keyword = previousIdentifier(code, loop.start);
  if (keyword?.name === 'await') keyword = previousIdentifier(code, keyword.start);
  if (keyword?.name !== 'for') return null;
  let bodyStart = loop.end + 1;
  bodyStart = skipWhitespace(code, bodyStart);
  return statementEnd(code, bodyStart, parenthesisEnds, braceEnds);
}

function enclosingBraceRange(ranges, index, fallback) {
  let enclosing = null;
  for (const range of ranges) {
    if (range.start < index && index < range.end &&
      (enclosing === null || range.start > enclosing.start)) {
      enclosing = range;
    }
  }
  return enclosing ?? { start: 0, end: fallback };
}

function addLoggerBinding(bindings, name, start, end, scopeStart, logger, mutable = false) {
  const existing = bindings.get(name) ?? [];
  existing.push({
    start: start,
    end: end,
    scopeStart: scopeStart,
    logger: logger,
    mutable: mutable
  });
  bindings.set(name, existing);
}

function loggerBindingAt(context, name, index) {
  const candidates = context.bindings.get(name) ?? [];
  let active = null;
  for (const candidate of candidates) {
    if (candidate.start <= index && index < candidate.end &&
      (active === null || candidate.scopeStart > active.scopeStart ||
        (candidate.scopeStart === active.scopeStart && candidate.start > active.start))) {
      active = candidate;
    }
  }
  return active;
}

function receiverIsLoggerAt(context, name, index) {
  const active = loggerBindingAt(context, name, index);
  return active === null ? context.roots.has(name) : active.logger;
}

function simpleAssignments(source) {
  const assignments = [];
  for (const match of source.matchAll(/\b([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    const start = match.index ?? 0;
    const assignmentStart = start + match[0].lastIndexOf('=');
    const before = source[assignmentStart - 1] ?? '';
    const after = source[assignmentStart + 1] ?? '';
    if ('=!<>+-*/%&|^?'.includes(before) || after === '=' || after === '>') continue;
    const value = /^\s*((?:\(\s*)*[A-Za-z_$][\w$]*(?:\s*\))*)/
      .exec(source.slice(assignmentStart + 1));
    if (value === null) continue;
    assignments.push({
      name: match[1],
      assigned: unwrappedIdentifier(value[1]),
      start: start,
      assignmentStart: assignmentStart
    });
  }
  return assignments;
}

function loggerBindingContext(code, source, relativePath) {
  const roots = new Set(['Logger']);
  for (const statement of source.matchAll(
    /\bimport\s*\{[\s\S]*?\}\s*from\s*(['"])([^'"]+)\1\s*;?/g)) {
    if (!isLoggerModule(statement[2], relativePath)) continue;
    const start = statement.index ?? 0;
    const statementCode = code.slice(start, start + statement[0].length);
    for (const binding of statementCode.matchAll(
      /\bLogger\s+as\s+([A-Za-z_$][\w$]*)\b/g)) {
      roots.add(binding[1]);
    }
  }

  const bindings = new Map();
  const mutableAliases = [];
  const context = { roots: roots, bindings: bindings, mutableAliases: mutableAliases };
  const braceRanges = delimiterRanges(code, '{', '}');
  const parenthesisRanges = delimiterRanges(code, '(', ')');
  const braceEnds = new Map(braceRanges.map(range => [range.start, range.end]));
  const parenthesisEnds =
    new Map(parenthesisRanges.map(range => [range.start, range.end]));
  for (const declaration of code.matchAll(
    /\b(?:class|enum|function\s*\*?)\s+([A-Za-z_$][\w$]*)\b/g)) {
    const start = declaration.index ?? 0;
    const scope = enclosingBraceRange(braceRanges, start, code.length);
    addLoggerBinding(bindings, declaration[1], scope.start, scope.end, scope.start, false);
  }
  for (const parenthesis of parenthesisRanges) {
    const open = parenthesis.start;
    const close = parenthesis.end;
    const suffix = code.slice(close + 1);
    const arrow = /^\s*(?::[^;{}=]+)?\s*=>/.exec(suffix);
    const block = /^\s*(?::[^;{}=]+)?\s*\{/.exec(suffix);
    const previous = previousIdentifier(code, open);
    const isControlBlock = previous !== null &&
      CONTROL_CONDITION_KEYWORDS.has(previous.name);
    let bodyStart = -1;
    let bodyEnd = -1;
    if (arrow !== null) {
      bodyStart = close + 1 + arrow[0].length;
      while (bodyStart < code.length && /\s/.test(code[bodyStart])) bodyStart++;
      bodyEnd = code[bodyStart] === '{' ?
        (braceEnds.get(bodyStart) ?? code.length) : arrowExpressionEnd(code, bodyStart);
    } else if (!isControlBlock && previous !== null &&
      !previous.followsPropertyAccess && block !== null) {
      bodyStart = close + 1 + block[0].lastIndexOf('{');
      bodyEnd = braceEnds.get(bodyStart) ?? code.length;
    }
    if (bodyStart < 0) continue;
    for (const name of parameterNames(code.slice(open + 1, close))) {
      addLoggerBinding(bindings, name, bodyStart, bodyEnd, bodyStart, false);
    }
  }
  for (const match of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) {
    let bodyStart = (match.index ?? 0) + match[0].length;
    while (bodyStart < code.length && /\s/.test(code[bodyStart])) bodyStart++;
    const bodyEnd = code[bodyStart] === '{' ?
      (braceEnds.get(bodyStart) ?? code.length) : arrowExpressionEnd(code, bodyStart);
    addLoggerBinding(bindings, match[1], bodyStart, bodyEnd, bodyStart, false);
  }

  for (const binding of code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\b/g)) {
    const start = binding.index ?? 0;
    const loopEnd =
      forLoopShadowEnd(code, start, parenthesisRanges, parenthesisEnds, braceEnds);
    const scope = enclosingBraceRange(braceRanges, start, code.length);
    addLoggerBinding(
      bindings, binding[1], start, loopEnd ?? scope.end, start, false);
  }

  const declarations = variableDeclarators(code)
    .sort((left, right) => left.start - right.start);
  for (const declaration of declarations) {
    const start = declaration.start;
    const loopEnd =
      forLoopShadowEnd(code, start, parenthesisRanges, parenthesisEnds, braceEnds);
    const scope = enclosingBraceRange(braceRanges, start, code.length);
    const assignedLogger = declaration.assigned !== null &&
      receiverIsLoggerAt(context, declaration.assigned, start);
    if (declaration.kind !== 'const' && assignedLogger) {
      mutableAliases.push(declaration);
    }
    const logger = declaration.kind === 'const' && assignedLogger;
    addLoggerBinding(
      bindings, declaration.name, start, loopEnd ?? scope.end,
      loopEnd === null ? scope.start : start, logger, declaration.kind !== 'const');
  }

  const declarationAssignments =
    new Set(declarations
      .filter(declaration => declaration.assignmentStart >= 0)
      .map(declaration => declaration.assignmentStart));
  for (const assignment of simpleAssignments(code)) {
    if (declarationAssignments.has(assignment.assignmentStart)) continue;
    const binding = loggerBindingAt(context, assignment.name, assignment.start);
    if (binding?.mutable !== true || assignment.assigned === null) continue;
    if (receiverIsLoggerAt(context, assignment.assigned, assignment.start)) {
      mutableAliases.push(assignment);
    }
  }
  return context;
}

function isLoggerModule(specifier, relativePath) {
  if (specifier === '@arkdb/mysql') return true;
  if (!specifier.startsWith('.')) return false;
  const sourcePath = relativePath.replaceAll('\\', '/');
  const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), specifier));
  return resolved === 'orcasql_core/src/main/ets/core/diagnostics/Logger' ||
    resolved === 'orcasql_core/src/main/ets/core/diagnostics/Logger.ets';
}

function loggerCalls(source, relativePath) {
  const code = codeOnly(source);
  const context = loggerBindingContext(code, source, relativePath);
  const calls = [];
  const callPattern =
    /((?:\(\s*)*([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)?(?:\s*\))*)\s*\.\s*[diwef]\s*\(/g;
  for (const match of code.matchAll(callPattern)) {
    const start = match.index ?? 0;
    const opens = (match[1].match(/\(/g) ?? []).length;
    const closes = (match[1].match(/\)/g) ?? []).length;
    if (opens !== closes) continue;
    if (receiverFollowsMemberAccess(code, start) ||
      !receiverIsLoggerAt(context, match[2], start)) continue;
    const open = start + match[0].lastIndexOf('(');
    const end = closingParenthesis(code, open);
    if (end >= 0) {
      calls.push({
        index: start,
        code: code.slice(open + 1, end),
        codeOffset: open + 1,
        context: context
      });
    }
  }
  return { calls: calls, mutableAliases: context.mutableAliases };
}

function withoutSafeLoggerValues(source, codeOffset, context) {
  let result = source;
  const safeCall =
    /((?:\(\s*)*([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)?(?:\s*\))*)\s*\.\s*(?:errorToken|mask)\s*\(/g;
  let match = safeCall.exec(result);
  while (match !== null) {
    const absoluteIndex = codeOffset + (match.index ?? 0);
    const opens = (match[1].match(/\(/g) ?? []).length;
    const closes = (match[1].match(/\)/g) ?? []).length;
    if (receiverFollowsMemberAccess(result, match.index ?? 0) ||
      opens !== closes || !receiverIsLoggerAt(context, match[2], absoluteIndex)) {
      match = safeCall.exec(result);
      continue;
    }
    const start = match.index;
    const open = start + match[0].lastIndexOf('(');
    const end = closingParenthesis(result, open);
    if (end < 0) break;
    result = result.slice(0, start) + ' '.repeat(end - start + 1) + result.slice(end + 1);
    safeCall.lastIndex = start + 1;
    match = safeCall.exec(result);
  }
  return result;
}

function containsRawLoggerError(call) {
  let inspected = withoutSafeLoggerValues(
    call.code, call.codeOffset, call.context);
  if (/(?:\?\s*\.\s*|\.\s*)(?:message|errorMessage)\b/.test(inspected) ||
    /\basMessage\s*\(/.test(inspected)) {
    return true;
  }
  inspected = inspected.replace(
    /\(\s*(?:error|err|e)\s+as\s+[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\)\s*(?:\?\s*\.\s*|\.\s*)(?:kind|code|sqlState)\b/g,
    'metadata');
  inspected = inspected.replace(
    /(?<![\w.])(?:error|err|e)\s*(?:\?\s*\.\s*|\.\s*)(?:kind|code|sqlState)\b/g,
    'metadata');
  return /(?<![\w.])(?:error|err|e)\b/.test(inspected);
}

export function backupConfigurationViolations(configSource, moduleSource, workspaceSource) {
  const violations = [];
  let config;
  try {
    config = JSON.parse(configSource);
  } catch {
    return ['entry/src/main/resources/base/profile/backup_config.json: invalid JSON'];
  }
  const excludes = Array.isArray(config?.excludes) ? config.excludes : [];
  if (!excludes.some(entry => entry?.path === 'file://<files>/sql-editor-private')) {
    violations.push('backup_config.json must exclude sql-editor-private');
  }
  if (!/"resource"\s*:\s*"\$profile:backup_config"/.test(moduleSource)) {
    violations.push('entry module must reference $profile:backup_config');
  }
  const ownsPrivateRoot = /privateDir\s*=\s*ctx\.filesDir\s*\+\s*['"]\/sql-editor-private['"]/.test(
    workspaceSource);
  const workspaceUsesRoot = /new\s+EditorWorkspaceStore\(privateDir\)/.test(workspaceSource);
  const historyUsesRoot = /new\s+QueryHistoryStore\(privateDir\s*[,)]/.test(workspaceSource);
  if (!ownsPrivateRoot || !workspaceUsesRoot || !historyUsesRoot) {
    violations.push('workspace and history stores must use the same private directory');
  }
  return violations;
}

export function fileArchitectureViolations(relativePath, source) {
  const path = normalize(relativePath);
  const violations = [];
  if (RETIRED_SOURCE_DIRS.some(directory => path.startsWith(directory + '/'))) {
    violations.push(path + ': retired source path must remain empty');
  }
  if (path !== DRIVER_REGISTRY) {
    const imports = source.match(/import[\s\S]*?from\s+['"][^'"]+['"]\s*;/g) ?? [];
    for (const statement of imports) {
      const factories = statement.match(/\b[A-Z][A-Za-z0-9]*DriverFactory\b/g) ?? [];
      const concrete = factories.find(name => name !== 'DbDriverFactory');
      if (concrete !== undefined) {
        violations.push(location(path, source, source.indexOf(statement)) +
          ': concrete driver factory imports belong in DriverRegistry');
        break;
      }
    }
  }
  if (path.startsWith('entry/src/main/ets/workers/') ||
    path.startsWith('entry/src/main/ets/features/')) {
    const match = MYSQL_SQL.exec(source);
    if (match !== null) {
      violations.push(location(path, source, match.index) +
        ': MySQL-specific SQL belongs in the concrete driver');
    }
  }
  if (path === RESULT_PANE) {
    const pressureButtons = [
      ["Button('Release older')", "Button($r('app.string.release_older'))"],
      ["Button('Discard incoming')", "Button($r('app.string.discard_incoming'))"],
      ["Button('Cancel query')", "Button($r('app.string.cancel_query'))"]
    ].map(alternatives => alternatives.find(button => source.includes(button)) ?? alternatives[1]);
    const observedStore = /@(Prop|State|Link|ObjectLink)\b[^\n]*\bstore\s*:\s*WorkspaceResultStore\b/.exec(source);
    if (observedStore !== null) {
      violations.push(location(path, source, observedStore.index) +
        ': WorkspaceResultStore must stay outside ArkUI observation because rows contain typed arrays');
    }
    const resolver = /(^|\n)\s*resolveStore\s*:/.exec(source);
    const keyedResolver = /resolveStore\(this\.activeTabId,\s*this\.revision\)/.test(source);
    if (resolver !== null && !keyedResolver) {
      violations.push(location(path, source, resolver.index) +
        ': result store resolver must be reactive so tab changes refresh the lower pane');
    }
    if (!source.includes('onDiscardIncoming:') || !source.includes('onCancelRetention:') ||
      pressureButtons.some(button => !source.includes(button))) {
      violations.push(path + ': retention pressure must offer Release, Discard, and Cancel decisions');
    }
    if (source.includes('onCancelRetention:') &&
      (!source.includes('this.resultTabs().length > 0 && !this.retentionBlocked') ||
        !source.includes('!this.retentionBlocked && this.selectedResult() !== null') ||
        !source.includes('!this.retentionBlocked && this.showExportOptions'))) {
      violations.push(path + ': retention pressure actions must remain visible above secondary result controls');
    }
    if (source.includes('onCancelRetention:') &&
      (!source.includes('resultPaneContentMode(this.retentionBlocked, this.selectedPane)') ||
        !source.includes('this.contentMode() === ResultPaneContentMode.Pressure'))) {
      violations.push(path + ': retention pressure must take precedence over Results, Messages, and History');
    }
    if (source.includes(pressureButtons[2])) {
      const pressureStart = source.indexOf('retentionPressureContent() {');
      const pressureEnd = pressureStart >= 0 ? source.indexOf('\n  @Builder', pressureStart) : -1;
      const pressureSource = pressureStart >= 0 ? source.slice(pressureStart,
        pressureEnd > pressureStart ? pressureEnd : source.length) : source;
      if (!pressureSource.includes('Scroll()') ||
        !pressureSource.includes('.scrollable(ScrollDirection.Horizontal)')) {
        violations.push(path + ': retention pressure actions must remain horizontally scrollable');
      }
      for (const button of pressureButtons) {
        const buttonStart = pressureSource.indexOf(button);
        const nextButton = pressureSource.indexOf('Button(', buttonStart + button.length);
        const buttonSource = buttonStart >= 0 ? pressureSource.slice(buttonStart,
          nextButton > buttonStart ? nextButton : pressureSource.length) : '';
        if (!buttonSource.includes('.height(44)')) {
          violations.push(path + ': retention pressure actions must retain 44-vp targets');
          break;
        }
      }
    }
  }
  if (path === CODE_EDITOR_HOST) {
    const activation = source.indexOf("@Prop @Watch('onActivationChanged') activationRevision");
    const seedEnd = source.indexOf('@Prop initialScrollTop');
    if (activation >= 0 && seedEnd >= 0 && activation < seedEnd) {
      violations.push(location(path, source, activation) +
        ': editor activation seed must update before its watched revision trigger');
    }
  }
  if (path === ENGINE_WORKER &&
    (!source.includes('async onTruncation(truncation: QueryTruncation): Promise<boolean>') ||
      !source.includes('requestStatementTruncation(this.active)') ||
      !source.includes('activeStatements.requestTruncation(expected)') ||
      (source.match(/active\.cancellation\.request\(/g) ?? []).length < 3 ||
      /await\s+sessions\.cancel\(/.test(source))) {
    violations.push(path + ': result truncation cancellation must use the single-flight graceful control session');
  }
  if (path === ENGINE_WORKER) {
    const start = source.indexOf('async function handleDisconnect(');
    const end = start >= 0 ? source.indexOf('\nasync function ', start + 1) : -1;
    const handler = start >= 0 ? source.slice(start, end >= 0 ? end : source.length) : '';
    const succeedsAfterClose = /await\s+sessions\.closeProfile\(profileIdFor\(req\)\);\s*resp\.ok\s*=\s*true;/.test(
      handler);
    const preservesFailure = /catch\s*\(\s*error\s*\)\s*\{\s*applyError\(resp,\s*error(?:\s+as\s+Object)?\);/.test(
      handler);
    if (start >= 0 &&
      (!succeedsAfterClose || !preservesFailure || !handler.includes('Logger.errorToken(error as Object)'))) {
      violations.push(path + ': disconnect response must preserve a profile-close failure');
    }
  }
  if (path === ENGINE_WORKER) {
    const browserStart = source.indexOf('async function handleConnect(');
    const browserEnd = browserStart >= 0 ? source.indexOf('\nasync function ', browserStart + 1) : -1;
    const browserHandler = browserStart >= 0 ?
      source.slice(browserStart, browserEnd >= 0 ? browserEnd : source.length) : '';
    const browserHandoff = browserHandler.indexOf('const opening = sessions.openBrowser(');
    const browserOwned = browserHandler.indexOf('registryOwnsConnection = true;');
    const browserAwait = browserHandler.indexOf('await opening;');
    if (browserStart >= 0 && !(browserHandoff >= 0 && browserHandoff < browserOwned &&
      browserOwned < browserAwait)) {
      violations.push(path + ': browser connection ownership must transfer only after the registry accepts the open');
    }

    const editorStart = source.indexOf('async function handleOpenEditorSession(');
    const editorEnd = editorStart >= 0 ? source.indexOf('\nasync function ', editorStart + 1) : -1;
    const editorHandler = editorStart >= 0 ?
      source.slice(editorStart, editorEnd >= 0 ? editorEnd : source.length) : '';
    const editorHandoff = editorHandler.indexOf('const opening = sessions.openEditor(');
    const editorOwned = editorHandler.indexOf('editorRegistryOwnsConnection = true;');
    const editorAwait = editorHandler.indexOf('await opening;');
    if (editorStart >= 0 && !(editorHandoff >= 0 && editorHandoff < editorOwned &&
      editorOwned < editorAwait)) {
      violations.push(path + ': editor connection ownership must transfer only after the registry accepts the open');
    }
  }
  if (path === MENU_BAR &&
    /Text\((?:'Tools'|\$r\('app\.string\.menu_tools'\))\)[\s\S]*?\.accessibilityText\(this\.serverStatusAccessibilityText\)/.test(source)) {
    violations.push(path + ': Tools accessibility text must describe the Tools menu, not Server Status');
  }
  if (path === SERVER_METRICS_PANE) {
    const start = source.indexOf('processesCard()');
    const end = start >= 0 ? source.indexOf('\n  @Builder', start + 1) : -1;
    const processes = start >= 0 ? source.slice(start, end >= 0 ? end : source.length) : '';
    if (start >= 0 && (!processes.includes('List({ space: 0 })') ||
      !processes.includes('ListItem()') ||
      !processes.includes('.scrollable(ScrollDirection.Horizontal)') ||
      !processes.includes('.scrollBar(BarState.Auto)'))) {
      violations.push(path + ': process metrics must support vertical rows and horizontal columns');
    }
  }
  // Row-limit labels moved to SqlEditorContext so the workspace and the Preferences dialog
  // share one list; the documented choices must still exist, alongside the backing values.
  if (path === SQL_EDITOR_CONTEXT &&
    ((!source.includes("'Rows: 10,000'") && !source.includes("$r('app.string.rows_10000')")) ||
      (!source.includes("'Rows: 50,000'") && !source.includes("$r('app.string.rows_50000')")))) {
    violations.push(path + ': SQL result limits must include the documented 10,000 and 50,000 choices');
  }
  if (path === SQL_WORKSPACE && !source.includes('[100, 500, 1000, 5000, 10000, 50000]')) {
    violations.push(path + ': SQL result limits must include the documented 10,000 and 50,000 choices');
  }
  if (path === SQL_WORKSPACE &&
    (!source.includes('onDiscardIncoming: (): void => { this.discardIncomingResult(); },') ||
      !source.includes('onCancelRetention: (): void => { this.cancelRetentionBlockedStatement(); },'))) {
    violations.push(path + ': retention pressure actions must remain wired to workspace ownership');
  }
  if (path === SQL_WORKSPACE && source.includes('onCancelRetention:') &&
    (!source.includes("context.retentionStopRequested && event.event === 'rowChunk'") ||
      !source.includes('execution.acknowledge(event.sequence)'))) {
    violations.push(path + ': post-decision result rows must be acknowledged and dropped');
  }
  if (path === SQL_WORKSPACE &&
    (!source.includes(".height(this.editorTrackHidden() ? 0 : '100%')") ||
      !source.includes(".height(this.resultTrackHidden() ? 0 : '100%')"))) {
    violations.push(path + ': hidden narrow primary tracks must collapse to zero height');
  }
  const loggerAnalysis = loggerCalls(source, path);
  for (const declaration of loggerAnalysis.mutableAliases) {
    violations.push(location(path, source, declaration.start) +
      ': mutable Logger alias; use const');
  }
  for (const call of loggerAnalysis.calls) {
    if (containsRawLoggerError(call)) {
      violations.push(location(path, source, call.index) +
        ': raw exception data in Logger call; use Logger.errorToken');
    }
  }
  return violations;
}

export function templateStringViolations(stringSource) {
  const violations = [];
  let parsed;
  try {
    parsed = JSON.parse(stringSource);
  } catch {
    return ['entry/src/main/resources/base/element/string.json: invalid JSON'];
  }
  const placeholders = new Set(['label', 'description', 'module description']);
  for (const entry of Array.isArray(parsed?.string) ? parsed.string : []) {
    if (placeholders.has(entry?.value)) {
      violations.push(`string.json: ${entry.name} still uses the DevEco template value "${entry.value}"`);
    }
  }
  return violations;
}

export function accessibilityAnnouncementViolations(accessibilitySource) {
  // The screen reader reads announcements from EventInfo.textAnnouncedForAccessibility.
  // description/contents/text do not carry announcement text and produce silent events.
  if (!/textAnnouncedForAccessibility\s*:/.test(accessibilitySource)) {
    return ['SqlAccessibility must send textAnnouncedForAccessibility for announcements'];
  }
  return [];
}

export async function findArchitectureViolations(rootInput) {
  const root = rootInput instanceof URL ? fileURLToPath(rootInput) : resolve(rootInput);
  const violations = [];
  const sourceRoots = [join(root, 'entry', 'src', 'main', 'ets'),
    join(root, 'orcasql_core', 'src', 'main', 'ets')];
  for (const sourceRoot of sourceRoots) {
    for (const file of await sourceFiles(sourceRoot)) {
      const path = normalize(relative(root, file));
      violations.push(...fileArchitectureViolations(path, await readFile(file, 'utf8')));
    }
  }
  const backupConfig = await readFile(join(root, 'entry', 'src', 'main', 'resources', 'base',
    'profile', 'backup_config.json'), 'utf8');
  const moduleProfile = await readFile(join(root, 'entry', 'src', 'main', 'module.json5'), 'utf8');
  const workspace = await readFile(join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'components', 'SqlWorkspace.ets'), 'utf8');
  violations.push(...backupConfigurationViolations(backupConfig, moduleProfile, workspace));
  const appStrings = await readFile(join(root, 'entry', 'src', 'main', 'resources', 'base',
    'element', 'string.json'), 'utf8');
  violations.push(...templateStringViolations(appStrings));
  const accessibility = await readFile(join(root, 'entry', 'src', 'main', 'ets', 'features',
    'sql-editor', 'services', 'SqlAccessibility.ets'), 'utf8');
  violations.push(...accessibilityAnnouncementViolations(accessibility));
  return violations.sort();
}

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.ets')) files.push(path);
  }
  return files;
}

function normalize(path) {
  return path.split(sep).join('/');
}

function location(path, source, index) {
  const line = source.slice(0, Math.max(0, index)).split(/\r?\n/).length;
  return path + ':' + line;
}

if (process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const violations = await findArchitectureViolations(new URL('../..', import.meta.url));
  if (violations.length > 0) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Architecture guards passed.');
  }
}