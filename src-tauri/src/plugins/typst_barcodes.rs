//! Codificadores vectoriales puros de códigos 1D (Code 128B / EAN-13), QR y validación de color hex.

pub(crate) fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

/// Fase 9 #430: Encodes a 1D barcode (Code 128B or EAN-13) into a binary bar vector (`0` = white, `1` = black)
/// for crisp vector rendering inside Typst templates (`#render_barcode_block()`).
pub fn encode_barcode_1d_bars(code: &str, kind: &str) -> Option<Vec<u8>> {
    let trimmed = code.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if kind.eq_ignore_ascii_case("ean13") {
        return encode_ean13_bars(trimmed);
    }
    encode_code128b_bars(trimmed)
}

pub fn encode_ean13_bars(raw: &str) -> Option<Vec<u8>> {
    let digits: Vec<u8> = raw
        .bytes()
        .filter(|b| b.is_ascii_digit())
        .map(|b| b - b'0')
        .collect();
    if digits.len() != 12 && digits.len() != 13 {
        return None;
    }
    let mut full = digits[..12].to_vec();
    let sum: u32 = full
        .iter()
        .enumerate()
        .map(|(i, &d)| (d as u32) * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    let check = ((10 - (sum % 10)) % 10) as u8;
    if digits.len() == 13 && digits[12] != check {
        return None;
    }
    full.push(check);

    const L_CODES: [&str; 10] = [
        "0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011",
        "0110111", "0001011",
    ];
    const G_CODES: [&str; 10] = [
        "0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001",
        "0001001", "0010111",
    ];
    const R_CODES: [&str; 10] = [
        "1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100",
        "1001000", "1110100",
    ];
    const PARITY: [&str; 10] = [
        "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL",
        "LGGLGL",
    ];

    let mut bits = String::with_capacity(95);
    bits.push_str("101");
    let parity = PARITY[full[0] as usize].as_bytes();
    for i in 0..6 {
        let d = full[i + 1] as usize;
        bits.push_str(if parity[i] == b'L' {
            L_CODES[d]
        } else {
            G_CODES[d]
        });
    }
    bits.push_str("01010");
    for &d in &full[7..13] {
        bits.push_str(R_CODES[d as usize]);
    }
    bits.push_str("101");
    Some(
        bits.bytes()
            .map(|b| if b == b'1' { 1 } else { 0 })
            .collect(),
    )
}

pub fn encode_code128b_bars(text: &str) -> Option<Vec<u8>> {
    if !text.bytes().all(|b| (32..=126).contains(&b)) {
        return None;
    }
    const PATTERNS: [&str; 107] = [
        "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212",
        "221213", "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221",
        "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221",
        "312212", "322112", "322211", "212123", "212321", "232121", "111323", "131123", "131321",
        "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131",
        "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131",
        "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111",
        "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
        "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111", "111242",
        "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
        "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311",
        "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
    ];
    let mut codes: Vec<usize> = Vec::with_capacity(text.len() + 3);
    codes.push(104); // Start Code B
    let mut checksum: usize = 104;
    for (idx, b) in text.bytes().enumerate() {
        let val = (b - 32) as usize;
        codes.push(val);
        checksum += val * (idx + 1);
    }
    codes.push(checksum % 103);
    codes.push(106); // Stop

    let mut out = Vec::new();
    for code in codes {
        let pat = PATTERNS[code];
        for (i, ch) in pat.bytes().enumerate() {
            let run = (ch - b'0') as usize;
            let bit = if i % 2 == 0 { 1u8 } else { 0u8 };
            for _ in 0..run {
                out.push(bit);
            }
        }
    }
    Some(out)
}

/// Fase 4 #176: Pure-Rust deterministic Byte-mode QR code encoder (ISO/IEC 18004, Versions 1..=4, EC Level L).
/// Produces a square 0/1 matrix renderable natively as Typst rectangles with zero external dependencies.
pub fn encode_qr_matrix(text: &str) -> Option<Vec<Vec<u8>>> {
    let data = text.as_bytes();
    // Version table (1..=4, EC level L): (version, size, total_data_cw, ec_cw, alignment_center)
    let specs: &[(usize, usize, usize, usize, Option<usize>)] = &[
        (1, 21, 19, 7, None),
        (2, 25, 34, 10, Some(18)),
        (3, 29, 55, 15, Some(22)),
        (4, 33, 80, 20, Some(26)),
    ];
    let &(_ver, size, data_cw, ec_cw, align_c) = specs
        .iter()
        .find(|&&(_, _, dcw, _, _)| data.len() + 2 <= dcw)?;

    // Build bit stream: Byte mode (0100) + 8-bit length + bytes + terminator + pad
    let mut bits: Vec<u8> = Vec::with_capacity(data_cw * 8);
    let push_bits = |bits: &mut Vec<u8>, val: usize, count: usize| {
        for i in (0..count).rev() {
            bits.push(((val >> i) & 1) as u8);
        }
    };
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, data.len(), 8);
    for &b in data {
        push_bits(&mut bits, b as usize, 8);
    }
    let rem_bits = (data_cw * 8).saturating_sub(bits.len());
    bits.extend(std::iter::repeat_n(0, rem_bits.min(4)));
    while !bits.len().is_multiple_of(8) {
        bits.push(0);
    }
    let mut codewords: Vec<u8> = bits
        .chunks(8)
        .map(|c| c.iter().fold(0u8, |acc, &b| (acc << 1) | b))
        .collect();
    let pad_bytes = [0xECu8, 0x11u8];
    let mut p_idx = 0;
    while codewords.len() < data_cw {
        codewords.push(pad_bytes[p_idx % 2]);
        p_idx += 1;
    }

    // GF(256) Reed-Solomon generator & remainder (primitive poly 0x11D)
    fn gf_mul(mut a: u8, mut b: u8) -> u8 {
        let mut res = 0u8;
        while b > 0 {
            if b & 1 != 0 {
                res ^= a;
            }
            let hi = a & 0x80;
            a <<= 1;
            if hi != 0 {
                a ^= 0x1D;
            }
            b >>= 1;
        }
        res
    }
    let mut gen = vec![1u8];
    let mut alpha = 1u8;
    for _ in 0..ec_cw {
        let mut next = vec![0u8; gen.len() + 1];
        for (i, &g) in gen.iter().enumerate() {
            next[i] ^= g;
            next[i + 1] ^= gf_mul(g, alpha);
        }
        gen = next;
        alpha = gf_mul(alpha, 2);
    }
    let mut rem = vec![0u8; ec_cw];
    for &cw in &codewords {
        let factor = cw ^ rem[0];
        rem.rotate_left(1);
        rem[ec_cw - 1] = 0;
        for i in 0..ec_cw {
            rem[i] ^= gf_mul(gen[i + 1], factor);
        }
    }
    codewords.extend_from_slice(&rem);

    // Place function patterns
    let mut grid = vec![vec![0u8; size]; size];
    let mut reserved = vec![vec![false; size]; size];

    let place_finder = |grid: &mut Vec<Vec<u8>>, res: &mut Vec<Vec<bool>>, r0: isize, c0: isize| {
        for dr in -1..=7isize {
            for dc in -1..=7isize {
                let r = r0 + dr;
                let c = c0 + dc;
                if r < 0 || c < 0 || r >= size as isize || c >= size as isize {
                    continue;
                }
                let dark = (0..=6).contains(&dr)
                    && (0..=6).contains(&dc)
                    && (dr == 0
                        || dr == 6
                        || dc == 0
                        || dc == 6
                        || ((2..=4).contains(&dr) && (2..=4).contains(&dc)));
                grid[r as usize][c as usize] = u8::from(dark);
                res[r as usize][c as usize] = true;
            }
        }
    };
    place_finder(&mut grid, &mut reserved, 0, 0);
    place_finder(&mut grid, &mut reserved, 0, (size - 7) as isize);
    place_finder(&mut grid, &mut reserved, (size - 7) as isize, 0);

    // Timing patterns
    for i in 8..(size - 8) {
        let dark = u8::from(i.is_multiple_of(2));
        grid[6][i] = dark;
        reserved[6][i] = true;
        grid[i][6] = dark;
        reserved[i][6] = true;
    }

    // Alignment pattern (Versions 2..=4)
    if let Some(ac) = align_c {
        for dr in -2..=2isize {
            for dc in -2..=2isize {
                let r = (ac as isize + dr) as usize;
                let c = (ac as isize + dc) as usize;
                let dark = dr.abs() == 2 || dc.abs() == 2 || (dr == 0 && dc == 0);
                grid[r][c] = u8::from(dark);
                reserved[r][c] = true;
            }
        }
    }

    // Dark module & reserve format info areas
    grid[size - 8][8] = 1;
    reserved[size - 8][8] = true;
    for i in 0..9 {
        reserved[8][i] = true;
        reserved[i][8] = true;
    }
    for i in (size - 8)..size {
        reserved[8][i] = true;
        reserved[i][8] = true;
    }

    // Zig-zag data placement with Mask 0 ((r + c) % 2 == 0)
    let mut bit_idx = 0usize;
    let total_bits = codewords.len() * 8;
    let mut col = (size as isize) - 1;
    let mut upward = true;
    while col > 0 {
        if col == 6 {
            col -= 1;
        }
        for step in 0..size {
            let r = if upward { size - 1 - step } else { step };
            for dx in 0..2isize {
                let c = (col - dx) as usize;
                if reserved[r][c] {
                    continue;
                }
                let bit = if bit_idx < total_bits {
                    (codewords[bit_idx / 8] >> (7 - (bit_idx % 8))) & 1
                } else {
                    0
                };
                bit_idx += 1;
                let mask = u8::from((r + c).is_multiple_of(2));
                grid[r][c] = bit ^ mask;
            }
        }
        upward = !upward;
        col -= 2;
    }

    // Format information for EC Level L (01) + Mask 0 (000) -> 15-bit BCH + XOR 0x5412 = 0x77C4
    let fmt: u16 = 0x77C4;
    let fmt_bit = |i: usize| ((fmt >> (14 - i)) & 1) as u8;
    let coords1 = [
        (8, 0),
        (8, 1),
        (8, 2),
        (8, 3),
        (8, 4),
        (8, 5),
        (8, 7),
        (8, 8),
        (7, 8),
        (5, 8),
        (4, 8),
        (3, 8),
        (2, 8),
        (1, 8),
        (0, 8),
    ];
    for (i, &(r, c)) in coords1.iter().enumerate() {
        grid[r][c] = fmt_bit(i);
    }
    for i in 0..7 {
        grid[size - 1 - i][8] = fmt_bit(i);
    }
    for i in 0..8 {
        grid[8][size - 8 + i] = fmt_bit(7 + i);
    }

    Some(grid)
}
