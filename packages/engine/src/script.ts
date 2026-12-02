// Kịch bản dạng dữ liệu: hệ thống (bước viết Hub) sinh file này, template animation chỉ việc render.
// Mọi con số là minh họa.

export const FPS = 30;

// Mốc bắt đầu mỗi nhịp (frame). 30 frame = 1 giây.
export const BEAT = {
  calm: 0, // 0–3s
  cart: 90, // 3–9s
  open: 270, // 9–16s
  error: 480, // 16–24s
  inbox: 720, // 24–32s
  choice: 960, // 32–40s
  end: 1200, // 40–45s
};
export const DURATION = 1350;

export type Caption = {at: number; lead?: string; text: string};

// "lead" là từ khóa nhịp (Nhưng / Vì vậy) được tô màu riêng.
export const CAPTIONS: Caption[] = [
  {at: BEAT.calm, lead: 'POV:', text: 'Bạn là chủ shop online. Còn 60 giây nữa là mở sale 11/11.'},
  {at: BEAT.cart, text: '2.000 người đang chờ sẵn trong giỏ hàng.'},
  {at: BEAT.open, lead: 'Nhưng…', text: 'trang thanh toán bắt đầu quay vòng.'},
  {at: BEAT.error, lead: 'Vì vậy', text: 'bạn gọi cho bên làm web. Không ai bắt máy.'},
  {at: BEAT.inbox, lead: 'Nhưng', text: 'con bot vẫn đang trả lời: còn hàng, chốt đơn ngay…'},
  {at: BEAT.choice, text: 'Bạn có 10 giây: tắt bot, hay để nó tiếp tục hứa với khách?'},
];

export const NOTIFICATIONS = [
  {app: 'Giỏ hàng', text: '+214 người vừa thêm vào giỏ'},
  {app: 'Zalo OA', text: '58 tin nhắn mới'},
  {app: 'Facebook', text: '“11/11 mấy giờ mở vậy shop?”'},
  {app: 'Giỏ hàng', text: '+530 người vừa thêm vào giỏ'},
  {app: 'Zalo OA', text: '“Em canh từ 11h rồi nha”'},
  {app: 'Giỏ hàng', text: '+1.256 người vừa thêm vào giỏ'},
  {app: 'Facebook', text: '“Shop nhớ giữ size M cho em”'},
];

export const CALLEE = {initial: 'T', name: 'Anh Tuấn', role: 'bên làm web'};

export type Msg = {from: 'khach' | 'bot'; text: string};
const BOT_REPLY = 'Dạ còn hàng ạ! Chốt đơn ngay nha chị';
export const INBOX: Msg[] = [
  {from: 'khach', text: 'Sao không thanh toán được shop ơi?'},
  {from: 'bot', text: BOT_REPLY},
  {from: 'khach', text: 'Bấm thanh toán nó cứ quay hoài'},
  {from: 'bot', text: BOT_REPLY},
  {from: 'khach', text: 'Mất tiền rồi mà không thấy đơn???'},
  {from: 'bot', text: BOT_REPLY},
  {from: 'khach', text: 'Hủy giùm em, mai mua chỗ khác'},
  {from: 'bot', text: BOT_REPLY},
];

export const END_CARD = {
  question: 'Bạn sẽ làm gì?',
  options: ['TẮT BOT', 'ĐỂ NGUYÊN'],
  next: 'Phần 2: chuyện thật đã xảy ra với shop của mình.',
  footer: 'Nhân vật và số liệu minh họa',
};
