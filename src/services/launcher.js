import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAndValidateAllowedPath } from './security.js';
import { assertOptionalString, createValidationError, LIMITS } from './validator.js';

let inFlightPickerPromise = null;

// Windows 现代资源管理器风格文件夹选择对话框（Vista+ IFileOpenDialog FOS_PICKFOLDERS，异常时自动降级 WinForms FolderBrowserDialog）。
// 动态参数全部经环境变量传入，脚本本体为纯静态常量，彻底杜绝任何命令/引号注入。
export const WIN_FOLDER_PICKER_PS_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms

$csCode = @'
using System;
using System.Runtime.InteropServices;

namespace AllNotaNative {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  internal class FileOpenDialogRCW {}

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IFileOpenDialog {
    [PreserveSig] int Show([In] IntPtr parent);
    void SetFileTypes();
    void SetFileTypeIndex();
    void GetFileTypeIndex();
    void Advise();
    void Unadvise();
    void SetOptions([In] uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItem psi);
    void SetFolder([In, MarshalAs(UnmanagedType.Interface)] IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([In, MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([In, MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([In, MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
  }

  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IShellItem {
    void BindToHandler();
    void GetParent();
    void GetDisplayName([In] uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    void GetAttributes();
    void Compare();
  }

  public static class FolderPicker {
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int ERROR_CANCELLED_HR = unchecked((int)0x800704C7);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(
      string pszPath,
      IntPtr pbc,
      [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
      out IShellItem ppv
    );

    public static bool VerifyComReady() {
      var dlg = (IFileOpenDialog)(new FileOpenDialogRCW());
      Marshal.ReleaseComObject(dlg);
      return true;
    }

    public static string Show(IntPtr ownerHwnd, string title, string initialDir) {
      var dlg = (IFileOpenDialog)(new FileOpenDialogRCW());
      try {
        uint options;
        dlg.GetOptions(out options);
        dlg.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST);
        if (!string.IsNullOrWhiteSpace(title)) {
          dlg.SetTitle(title);
        }
        if (!string.IsNullOrWhiteSpace(initialDir)) {
          IShellItem initItem;
          int hrInit = SHCreateItemFromParsingName(initialDir, IntPtr.Zero, typeof(IShellItem).GUID, out initItem);
          if (hrInit == 0 && initItem != null) {
            dlg.SetFolder(initItem);
            Marshal.ReleaseComObject(initItem);
          }
        }
        int hr = dlg.Show(ownerHwnd);
        if (hr == ERROR_CANCELLED_HR) {
          return "";
        }
        if (hr != 0) {
          Marshal.ThrowExceptionForHR(hr);
        }
        IShellItem resultItem;
        dlg.GetResult(out resultItem);
        string selectedPath;
        resultItem.GetDisplayName(SIGDN_FILESYSPATH, out selectedPath);
        Marshal.ReleaseComObject(resultItem);
        return selectedPath ?? "";
      } finally {
        Marshal.ReleaseComObject(dlg);
      }
    }
  }
}
'@

Add-Type -TypeDefinition $csCode

if ($env:ALLNOTA_PICKER_VERIFY_ONLY -eq '1') {
  $ready = [AllNotaNative.FolderPicker]::VerifyComReady()
  Write-Output (ConvertTo-Json -Compress @{ ok = $ready; verifyOnly = $true })
  exit 0
}

$title = if ($env:ALLNOTA_PICKER_TITLE) { $env:ALLNOTA_PICKER_TITLE } else { '选择本地文件夹' }
$initDir = if ($env:ALLNOTA_PICKER_INIT_DIR) { $env:ALLNOTA_PICKER_INIT_DIR } else { '' }

$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Width = 0
$owner.Height = 0
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$owner.Location = New-Object System.Drawing.Point(-32000, -32000)
$owner.Show()
$owner.Activate()

$picked = ''
try {
  try {
    $picked = [AllNotaNative.FolderPicker]::Show($owner.Handle, $title, $initDir)
  } catch {
    $fb = New-Object System.Windows.Forms.FolderBrowserDialog
    $fb.Description = $title
    $fb.ShowNewFolderButton = $true
    if ($initDir -and (Test-Path -LiteralPath $initDir)) {
      $fb.SelectedPath = $initDir
    }
    if ($fb.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
      $picked = $fb.SelectedPath
    }
    $fb.Dispose()
  }
} finally {
  $owner.Close()
  $owner.Dispose()
}

if ([string]::IsNullOrWhiteSpace($picked)) {
  Write-Output (ConvertTo-Json -Compress @{ cancelled = $true; path = $null })
} else {
  Write-Output (ConvertTo-Json -Compress @{ cancelled = $false; path = $picked })
}
`;

export function resolveNearestExistingDirectory(rawDir) {
  if (typeof rawDir !== 'string') return '';
  const cleaned = rawDir.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!cleaned || !path.isAbsolute(cleaned)) return '';
  let current = path.resolve(cleaned);
  for (let i = 0; i < 12; i += 1) {
    try {
      if (fs.existsSync(current) && fs.statSync(current).isDirectory()) {
        return current;
      }
    } catch {
      // ignore inaccessible intermediate paths
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return '';
}

function defaultWindowsPickerImpl({ title, initialDir, verifyOnly = false }) {
  if (process.platform !== 'win32') {
    const err = new Error('当前系统环境不支持 Windows 原生目录选择对话框，请直接输入路径');
    err.code = 'UNSUPPORTED_PLATFORM';
    throw err;
  }
  const encoded = Buffer.from(WIN_FOLDER_PICKER_PS_SCRIPT, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5 * 60 * 1000,
        env: {
          ...process.env,
          ALLNOTA_PICKER_TITLE: title || '选择本地文件夹',
          ALLNOTA_PICKER_INIT_DIR: initialDir || '',
          ALLNOTA_PICKER_VERIFY_ONLY: verifyOnly ? '1' : '0',
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim().slice(0, 240);
          const wrapped = new Error(`唤起系统文件夹选择窗口失败: ${detail}`);
          wrapped.code = 'PICKER_FAILED';
          reject(wrapped);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        const lastLine = lines[lines.length - 1] || '';
        try {
          const parsed = JSON.parse(lastLine);
          resolve(parsed);
        } catch {
          const wrapped = new Error('解析目录选择结果失败');
          wrapped.code = 'PICKER_PARSE_ERROR';
          reject(wrapped);
        }
      },
    );
  });
}

/**
 * 弹出本地系统原生文件夹选择对话框（返回用户选中的真实绝对路径，取消时返回 cancelled: true）。
 */
export async function pickDirectoryDialog({
  title,
  initialDir,
  logger,
  pickerImpl = defaultWindowsPickerImpl,
} = {}) {
  const cleanTitle = assertOptionalString(title, 'title', 120) || '选择本地文件夹';
  const cleanInitRaw = assertOptionalString(initialDir, 'initialDir', LIMITS.CONFIG_PATH_MAX_LEN) || '';
  const resolvedInitDir = resolveNearestExistingDirectory(cleanInitRaw);

  if (inFlightPickerPromise) {
    const err = new Error('当前已有一个文件夹选择窗口处于打开状态，请先在弹窗中完成选择或取消');
    err.code = 'PICKER_BUSY';
    err.status = 409;
    throw err;
  }

  inFlightPickerPromise = (async () => {
    const res = await pickerImpl({
      title: cleanTitle,
      initialDir: resolvedInitDir,
    });
    const cancelled = Boolean(res?.cancelled) || !res?.path;
    const pickedPath = !cancelled && typeof res.path === 'string' ? path.resolve(res.path.trim()) : null;
    logger?.info('directory_picker_completed', { cancelled, hasInitialDir: Boolean(resolvedInitDir) });
    return {
      ok: true,
      cancelled,
      path: pickedPath,
    };
  })();

  try {
    return await inFlightPickerPromise;
  } finally {
    inFlightPickerPromise = null;
  }
}

function defaultExecExplorer(args) {
  return new Promise((resolve, reject) => {
    execFile('explorer.exe', args, { windowsHide: false }, (err) => {
      // Windows explorer.exe 即使正常打开文件夹也经常返回退出码 1；
      // 仅当出现 ENOENT / EINVAL / EACCES 等字符串系统错误码时才视为启动失败。
      if (err && typeof err.code === 'string') {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

/**
 * 极简安全唤起（Explorer-only）：
 * - 目录：直接打开该文件夹
 * - 文件（或显式传 select=true）：强制使用 /select, 高亮定位该文件，绝不直接运行 .exe/.bat/.lnk！
 */
export async function openInExplorer(targetPath, {
  select = false,
  workspaceRoot,
  academicRoot,
  dataDir,
  extraRoots = [],
  logger,
  execImpl = defaultExecExplorer,
} = {}) {
  const resolved = resolveAndValidateAllowedPath(targetPath, {
    workspaceRoot,
    academicRoot,
    dataDir,
    extraRoots,
    logger,
  });

  if (!fs.existsSync(resolved)) {
    const err = new Error(`目标路径不存在: ${resolved}`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  const stat = fs.statSync(resolved);
  const shouldSelect = stat.isFile() || select === true;
  const args = shouldSelect ? [`/select,${resolved}`] : [resolved];

  try {
    await execImpl(args);
    logger?.info('explorer_opened', {
      mode: shouldSelect ? 'select' : 'folder',
      isFile: stat.isFile(),
    });
    return {
      opened: true,
      mode: shouldSelect ? 'select' : 'folder',
      path: resolved,
    };
  } catch (err) {
    logger?.error('explorer_open_failed', { error: err });
    throw err;
  }
}
