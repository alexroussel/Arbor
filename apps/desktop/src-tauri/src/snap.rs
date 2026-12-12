//! Windows 11 snap layouts for the app-drawn maximize button.
//!
//! The window has no native title bar and the webview covers the whole client area, so
//! Windows never learns where the maximize button is and does not offer its snap layouts
//! flyout. A small native child window is kept over the button drawn by the page: it answers
//! `WM_NCHITTEST` with `HTMAXBUTTON` (what Windows looks for), maximizes or restores on click,
//! and tells the page when the pointer enters or leaves so the button can show its hover state.

use serde::Deserialize;
use specta::Type;

/// The maximize button's box, in CSS pixels from the window's top-left corner.
#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct ButtonRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Emitted when the pointer enters (`true`) or leaves (`false`) the maximize button.
#[cfg_attr(not(windows), allow(dead_code))]
pub const HOVER_EVENT: &str = "window:maximize-hover";

#[cfg(windows)]
mod imp {
    use super::{ButtonRect, HOVER_EVENT};
    use std::cell::{Cell, RefCell};
    use tauri::{Emitter, WebviewWindow};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::ValidateRect;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, GetParent, IsZoomed, LoadCursorW, RegisterClassW,
        SendMessageW, SetCursor, SetWindowPos, ShowWindow, HTMAXBUTTON, HWND_TOP, IDC_ARROW,
        SC_MAXIMIZE, SC_RESTORE, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNA, WM_ERASEBKGND, WM_NCHITTEST,
        WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_PAINT,
        WM_SETCURSOR, WM_SYSCOMMAND, WNDCLASSW, WS_CHILD,
    };

    // All of this runs on the main (UI) thread, which owns the windows.
    thread_local! {
        static OVERLAY: Cell<HWND> = const { Cell::new(std::ptr::null_mut()) };
        static HOVER: Cell<bool> = const { Cell::new(false) };
        static WINDOW: RefCell<Option<WebviewWindow>> = const { RefCell::new(None) };
    }

    const CLASS: &[u16] = &[
        b'A' as u16,
        b'r' as u16,
        b'b' as u16,
        b'o' as u16,
        b'r' as u16,
        b'S' as u16,
        b'n' as u16,
        b'a' as u16,
        b'p' as u16,
        0,
    ];

    fn hover(on: bool) {
        if HOVER.with(|h| h.replace(on)) == on {
            return;
        }
        WINDOW.with(|w| {
            if let Some(w) = w.borrow().as_ref() {
                let _ = w.emit_to(w.label(), HOVER_EVENT, on);
            }
        });
    }

    unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_NCHITTEST => {
                if !HOVER.with(Cell::get) {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                    hover(true);
                }
                HTMAXBUTTON as LRESULT
            }
            WM_NCMOUSELEAVE => {
                hover(false);
                0
            }
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if wp == HTMAXBUTTON as WPARAM => 0,
            WM_NCLBUTTONUP if wp == HTMAXBUTTON as WPARAM => {
                let parent = GetParent(hwnd);
                let command = if IsZoomed(parent) != 0 {
                    SC_RESTORE
                } else {
                    SC_MAXIMIZE
                };
                SendMessageW(parent, WM_SYSCOMMAND, command as WPARAM, 0);
                0
            }
            WM_SETCURSOR => {
                SetCursor(LoadCursorW(std::ptr::null_mut(), IDC_ARROW));
                1
            }
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                ValidateRect(hwnd, std::ptr::null());
                0
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }

    fn overlay(parent: HWND) -> HWND {
        let existing = OVERLAY.with(Cell::get);
        if !existing.is_null() {
            return existing;
        }
        // SAFETY: plain Win32 calls on the UI thread with valid, null-terminated arguments.
        let hwnd = unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let class = WNDCLASSW {
                lpfnWndProc: Some(proc),
                hInstance: instance,
                lpszClassName: CLASS.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassW(&class);
            CreateWindowExW(
                0,
                CLASS.as_ptr(),
                std::ptr::null(),
                WS_CHILD,
                0,
                0,
                0,
                0,
                parent,
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            )
        };
        OVERLAY.with(|o| o.set(hwnd));
        hwnd
    }

    pub fn place(window: &WebviewWindow, rect: Option<ButtonRect>) {
        let Ok(parent) = window.hwnd() else { return };
        let parent = parent.0 as HWND;
        WINDOW.with(|w| *w.borrow_mut() = Some(window.clone()));
        let hwnd = overlay(parent);
        if hwnd.is_null() {
            return;
        }
        let scale = window.scale_factor().unwrap_or(1.0);
        let px = |v: f64| (v * scale).round() as i32;
        // SAFETY: `hwnd` is the overlay created above, owned by this thread.
        unsafe {
            match rect {
                Some(r) if r.width > 0.0 && r.height > 0.0 => {
                    SetWindowPos(
                        hwnd,
                        HWND_TOP,
                        px(r.x),
                        px(r.y),
                        px(r.width),
                        px(r.height),
                        SWP_NOACTIVATE,
                    );
                    ShowWindow(hwnd, SW_SHOWNA);
                }
                _ => {
                    ShowWindow(hwnd, SW_HIDE);
                    hover(false);
                }
            }
        }
    }
}

/// Places the snap layouts overlay over the maximize button, or hides it (`None`).
/// Does nothing outside Windows.
pub fn place(window: &tauri::WebviewWindow, rect: Option<ButtonRect>) {
    #[cfg(windows)]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || imp::place(&w, rect));
    }
    #[cfg(not(windows))]
    let _ = (window, rect);
}
