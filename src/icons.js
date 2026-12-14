// One SVG icon set (lucide). Only the icons imported here are bundled.
import {
  TextCursorInput,
  House, LayoutGrid, Files, Star, Clock, FolderOpen, Search, Sun, Moon, User, Plus, X,
  ChevronLeft, ChevronRight, ChevronUp, ChevronDown, ZoomIn, ZoomOut, MoveHorizontal, PanelLeft, Download,
  Printer, Layers, Hand, Highlighter, Pencil, Square, Type, Signature, Eraser, Undo2, Save, Trash2,
  PenLine, RotateCw, Copy, FileText, FileImage, FileSpreadsheet, File, Presentation, Merge, Scissors,
  FileOutput, ArrowDownUp, Droplet, Hash, Tag, Images, FileArchive, FileType, ArrowRight, Check,
  CircleAlert, Info, Bookmark, FilePlus, FileX, Upload, Contrast, PenTool, MoreHorizontal, CloudUpload,
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight, AlignJustify, List, ListOrdered,
  IndentIncrease, IndentDecrease, Image, Table, Link, SeparatorHorizontal, Minus, Redo2, RemoveFormatting,
  Subscript, Superscript, Calendar, Quote, Baseline, FilePenLine, Ruler, RectangleHorizontal, RectangleVertical, Pilcrow, PanelTop, PanelBottom, ShieldCheck, WifiOff, Sparkles, ClipboardPen, TableOfContents, Replace
} from 'lucide'

const ICONS = {
  home: House, tools: LayoutGrid, files: Files, star: Star, clock: Clock, open: FolderOpen, search: Search,
  sun: Sun, moon: Moon, user: User, plus: Plus, x: X, left: ChevronLeft, right: ChevronRight, up: ChevronUp,
  down: ChevronDown, zoomIn: ZoomIn, zoomOut: ZoomOut, fit: MoveHorizontal, panel: PanelLeft, download: Download,
  editText: TextCursorInput,
  print: Printer, layers: Layers, hand: Hand, highlight: Highlighter, pencil: Pencil, square: Square, type: Type,
  signature: Signature, eraser: Eraser, undo: Undo2, save: Save, trash: Trash2, rename: PenLine, rotate: RotateCw,
  copy: Copy, fileText: FileText, fileImage: FileImage, fileSheet: FileSpreadsheet, file: File, slides: Presentation,
  merge: Merge, scissors: Scissors, fileOut: FileOutput, reorder: ArrowDownUp, droplet: Droplet, hash: Hash, tag: Tag,
  images: Images, archive: FileArchive, fileType: FileType, arrow: ArrowRight, check: Check, alert: CircleAlert,
  info: Info, bookmark: Bookmark, filePlus: FilePlus, fileX: FileX, upload: Upload, contrast: Contrast,
  penTool: PenTool, more: MoreHorizontal, cloudUpload: CloudUpload,
  bold: Bold, italic: Italic, underline: Underline, strike: Strikethrough, alignL: AlignLeft, alignC: AlignCenter,
  alignR: AlignRight, alignJ: AlignJustify, ul: List, ol: ListOrdered, indent: IndentIncrease, outdent: IndentDecrease,
  image: Image, table: Table, link: Link, pageBreak: SeparatorHorizontal, hr: Minus, redo: Redo2, clearFmt: RemoveFormatting,
  sub: Subscript, sup: Superscript, calendar: Calendar, quote: Quote, textColor: Baseline, edit: FilePenLine, ruler: Ruler,
  landscape: RectangleHorizontal, portrait: RectangleVertical, para: Pilcrow, header: PanelTop, footer: PanelBottom, shield: ShieldCheck, offline: WifiOff, sparkles: Sparkles,
  form: ClipboardPen, toc: TableOfContents, replace: Replace
}

const attrs = o => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(' ')

/** icon('star', 18) -> '<svg ...>' string */
export function icon(name, size = 18, extra = '') {
  const node = ICONS[name]
  if (!node) return ''
  const body = node.map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join('')
  return `<svg class="ic ${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}
