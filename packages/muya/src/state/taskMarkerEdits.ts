import type { IMarkdownToStateOptions } from './markdownToState';
import type { ITaskListItemState, ITaskListState, TState } from './types';
import { MarkdownToState } from './markdownToState';
import { projectMarkdownMedia } from './mediaProjection';

export interface ITaskToggle {
    /** Child indices in the rendered tree, starting at the document root. */
    path: number[];
    checked: boolean;
}

function tasksIn(block: TState): ITaskListItemState[] {
    const tasks: ITaskListItemState[] = [];
    function visit(node: TState) {
        if (node.name === 'task-list-item')
            tasks.push(node);
        if ('children' in node)
            node.children.forEach(visit);
    }
    visit(block);
    return tasks;
}

// Re-parsing one root can change list numbering or looseness, but must
// preserve every path and checked state used for the edit.
function matchesRenderedTasks(parsed: TState, rendered: TState): boolean {
    if (parsed.name !== rendered.name)
        return false;
    if (parsed.name === 'task-list-item' && rendered.name === 'task-list-item' && parsed.meta.checked !== rendered.meta.checked)
        return false;
    if (!('children' in parsed) || !('children' in rendered))
        return true;
    return parsed.children.length === rendered.children.length
        && parsed.children.every((child, index) => matchesRenderedTasks(child, rendered.children[index]!));
}

function toggleItem(root: TState, target: ITaskToggle, autoCheck: boolean) {
    const parents: TState[] = [];
    let node: TState | undefined = root;
    for (const index of target.path.slice(1)) {
        if (!node || !('children' in node))
            return;
        parents.push(node);
        node = node.children[index];
    }
    if (node?.name !== 'task-list-item' || node.meta.checked !== target.checked)
        return;

    function setChecked(item: ITaskListItemState) {
        item.meta.checked = !target.checked;
        // Match TaskListCheckbox, which cascades through the last direct task list.
        const nested = item.children.filter((child): child is ITaskListState => child.name === 'task-list').at(-1);
        if (autoCheck && nested)
            nested.children.forEach(setChecked);
    }
    setChecked(node);
    if (!autoCheck)
        return;
    while (parents.length >= 2) {
        const list = parents.pop();
        const parent = parents.pop();
        if (list?.name !== 'task-list' || parent?.name !== 'task-list-item')
            break;
        const checked = list.children.every(child => child.meta.checked);
        if (parent.meta.checked === checked)
            break;
        parent.meta.checked = checked;
    }
}

function flip(text: string, positions: number[]) {
    const parts: string[] = [];
    let start = 0;
    for (const position of positions) {
        parts.push(text.slice(start, position), text[position] === ' ' ? 'x' : ' ');
        start = position + 1;
    }
    return parts.join('') + text.slice(start);
}

// A quoted or indented list loses its container prefixes during lexing. When
// code or prose also contains markers, probe the parser with one bit of each
// candidate's index at a time. Only genuine markers change a task's checked
// field. This disambiguates all items together, even with identical labels.
function markerPositions(text: string, parser: MarkdownToState, tasks: ITaskListItemState[]) {
    const positions = Array.from(text.matchAll(/[ \t]\[[ x]\](?=[ \t\n]|$)/gi), match => match.index + 2);
    if (positions.length < tasks.length)
        return;
    if (positions.length === tasks.length)
        return positions;

    const indices = tasks.map(() => 0);
    for (let bit = 1; bit < positions.length; bit *= 2) {
        const probe = flip(text, positions.filter((_, i) => (i & bit) !== 0));
        const root = parser.generate(probe)[0];
        const results = root && tasksIn(root);
        if (results?.length !== tasks.length)
            return;
        for (const [index, task] of results.entries()) {
            if (task.meta.checked !== tasks[index]!.meta.checked)
                indices[index]! += bit;
        }
    }
    return indices.map(index => positions[index]);
}

/** Resolve a task in a rendered root block to verified UTF-16 edits in its LF source. */
export function taskMarkerEdits(
    markdown: string,
    target: ITaskToggle,
    options: Partial<IMarkdownToStateOptions>,
    autoCheck: boolean,
    rendered?: TState,
) {
    const projection = projectMarkdownMedia(markdown);
    const text = projection?.markdown ?? markdown;
    const parser = new MarkdownToState({ ...options, frontMatter: false, preserveLeadingEmptyParagraphs: false });
    const states = parser.generate(text);
    const root = states[0];
    if (!root)
        return [];
    const tasks = tasksIn(root);
    if (!tasks.length || (rendered && !matchesRenderedTasks(root, rendered)))
        return [];
    const positions = markerPositions(text, parser, tasks);
    if (!positions)
        return [];

    const before = tasks.map(task => task.meta.checked);
    toggleItem(root, target, autoCheck);
    const changed: number[] = [];
    for (const [index, task] of tasks.entries()) {
        if (task.meta.checked === before[index])
            continue;
        const position = positions[index];
        if (position === undefined || position <= (changed.at(-1) ?? -1) || (text[position] === ' ') !== task.meta.checked)
            return [];
        changed.push(position);
    }
    // Reject ambiguous matches unless reparsing changes exactly the requested metadata.
    if (!changed.length || JSON.stringify(parser.generate(flip(text, changed))) !== JSON.stringify(states))
        return [];
    return changed.map((position) => {
        const from = projection?.sourceOffset(position) ?? position;
        return { from, to: from + 1, insert: text[position] === ' ' ? 'x' : ' ' };
    });
}
