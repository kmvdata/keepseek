import * as vscode from 'vscode';

/**
 * Saves the editor buffer behind a composer reference when the reference is
 * inserted into the composer or submitted.
 *
 * Reference expansion streams the on-disk bytes without opening the whole
 * document, and a dirty editor buffer can differ from disk. Saving here keeps
 * the two in step and avoids expansion or a later Apply/command reading stale
 * bytes or tripping over a dirty editor.
 *
 * This writes the user's own buffer, not model output: it never goes through
 * DraftEdit/ChangeSet, approval, or a project write lease. The conditions below
 * are the whole authorization: the URI must be a plain `file:` inside a workspace
 * folder and the matching open document must be dirty. External paths stay
 * read-only, directory references have no document, and the copies KeepSeek itself
 * writes under `globalStorage` (dropped-file and text-reference copies) are never
 * inside a workspace folder.
 *
 * Failure is silent by contract — callers must treat `false` as "nothing saved"
 * and still insert the reference. No content is read, rewritten, or stat'ed.
 */
export async function saveDirtyReferenceDocument(uri: vscode.Uri): Promise<boolean> {
  try {
    if (uri.scheme !== 'file') return false;
    if (!vscode.workspace.getWorkspaceFolder(uri)) return false;
    const document = vscode.workspace.textDocuments.find((candidate) => candidate.uri.toString() === uri.toString()
      || (candidate.uri.scheme === 'file' && candidate.uri.fsPath === uri.fsPath));
    if (!document || !document.isDirty) return false;
    return await document.save();
  } catch {
    return false;
  }
}
