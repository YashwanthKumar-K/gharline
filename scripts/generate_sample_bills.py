"""Generate synthetic, watermarked sample bill and prescription PNGs (zero real PII)."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "sample_data" / "bills"


def _load_font(filename: str, size: int) -> ImageFont.FreeTypeFont:
    font_path = Path(r"C:\Windows\Fonts") / filename
    if font_path.is_file():
        return ImageFont.truetype(str(font_path), size=size)
    return ImageFont.load_default(size=size)


def _draw_watermark_ribbon(draw: ImageDraw.ImageDraw, width: int, text: str) -> None:
    draw.rectangle([0, 0, width, 64], fill=(185, 28, 28))
    font = _load_font("arialbd.ttf", 28)
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw.text(((width - tw) // 2, 16), text, fill=(255, 255, 255), font=font)


def _draw_diagonal_stamp(img: Image.Image, text: str) -> None:
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    stamp_font = _load_font("arialbd.ttf", 72)
    bbox = od.textbbox((0, 0), text, font=stamp_font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad = 24
    box_img = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    bd = ImageDraw.Draw(box_img)
    bd.rectangle(
        [4, 4, tw + pad * 2 - 4, th + pad * 2 - 4],
        outline=(185, 28, 28, 70),
        width=6,
    )
    bd.text((pad, pad - 6), text, fill=(185, 28, 28, 65), font=stamp_font)
    rotated = box_img.rotate(18, expand=True)
    x = (img.width - rotated.width) // 2
    y = int(img.height * 0.72) - rotated.height // 2
    overlay.alpha_composite(rotated, (x, y))
    combined = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")
    img.paste(combined)


def generate_electricity_bill(out_path: Path) -> None:
    w, h = 1200, 1520
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    f_title = _load_font("arialbd.ttf", 40)
    f_sub = _load_font("arial.ttf", 24)
    f_head = _load_font("arialbd.ttf", 26)
    f_body = _load_font("arial.ttf", 24)
    f_mono = _load_font("consola.ttf", 24)
    f_mono_b = _load_font("consolab.ttf", 26)
    f_total = _load_font("arialbd.ttf", 36)

    _draw_watermark_ribbon(draw, w, "SAMPLE DATA — FABRICATED   |   NO REAL ACCOUNT OR PII")

    # Outer frame
    draw.rectangle([48, 96, w - 48, h - 56], outline=(24, 34, 68), width=4)

    # Header block
    draw.rectangle([48, 96, w - 48, 238], fill=(238, 242, 255), outline=(24, 34, 68), width=3)
    draw.text((88, 124), "DEMO POWER CORP (SAMPLE)", fill=(24, 34, 68), font=f_title)
    draw.text((88, 178), "Monthly Electricity Supply Statement — Synthetic Test Document", fill=(55, 65, 95), font=f_sub)

    # Bill meta two-column box
    y = 280
    draw.text((88, y), "Consumer Name:", fill=(75, 85, 110), font=f_head)
    draw.text((340, y), "Sample Household A (Demo)", fill=(20, 20, 35), font=f_body)
    draw.text((710, y), "Bill Date:", fill=(75, 85, 110), font=f_head)
    draw.text((890, y), "20 Dec 2026", fill=(20, 20, 35), font=f_mono)

    y += 50
    draw.text((88, y), "Consumer ID:", fill=(75, 85, 110), font=f_head)
    draw.text((340, y), "DEMO-000-4821", fill=(20, 20, 35), font=f_mono_b)
    draw.text((710, y), "Due Date:", fill=(185, 28, 28), font=f_head)
    draw.text((890, y), "05 Jan 2027", fill=(185, 28, 28), font=f_mono_b)

    y += 50
    draw.text((88, y), "Meter Number:", fill=(75, 85, 110), font=f_head)
    draw.text((340, y), "SAMPLE-MTR-0091", fill=(20, 20, 35), font=f_mono)
    draw.text((680, y), "Billing Period:", fill=(75, 85, 110), font=f_head)
    draw.text((890, y), "19 Nov - 19 Dec", fill=(20, 20, 35), font=f_mono)

    y += 50
    draw.text((88, y), "Service Address:", fill=(75, 85, 110), font=f_head)
    draw.text((340, y), "000 Sample Lane, Demo Nagar, Test City 000000", fill=(20, 20, 35), font=f_body)

    # Reading table
    y = 520
    draw.text((88, y - 40), "Meter Reading Summary", fill=(24, 34, 68), font=f_head)
    cols = [88, 340, 592, 844, w - 88]
    rows_reading = [
        ("Previous Reading", "Current Reading", "Units Consumed", "Tariff Category"),
        ("4,180 kWh", "4,492 kWh", "312 kWh", "LT-1 (Demo)"),
    ]
    for r_idx, row in enumerate(rows_reading):
        row_h = 56
        fill = (24, 34, 68) if r_idx == 0 else (255, 255, 255)
        fg = (255, 255, 255) if r_idx == 0 else (20, 20, 35)
        draw.rectangle([cols[0], y, cols[-1], y + row_h], fill=fill, outline=(24, 34, 68), width=2)
        for c_idx in range(4):
            draw.line([(cols[c_idx], y), (cols[c_idx], y + row_h)], fill=(24, 34, 68), width=2)
            font = f_head if r_idx == 0 else f_mono_b
            draw.text((cols[c_idx] + 16, y + 14), row[c_idx], fill=fg, font=font)
        y += row_h

    # Charge breakdown table
    y = 700
    draw.text((88, y - 40), "Charge Breakdown (INR)", fill=(24, 34, 68), font=f_head)
    c_cols = [88, 760, w - 88]
    charge_rows = [
        ("Charge Item", "Amount (₹)"),
        ("Energy Charges (312 kWh — slab rate)", "1,248.00"),
        ("Fixed Supply Charge", "110.00"),
        ("Electricity Duty & Meter Rent", "70.50"),
        ("Arrears / Previous Balance", "0.00"),
        ("Total Amount Payable by 05 Jan 2027", "₹1,428.50"),
    ]
    for r_idx, (label, amt) in enumerate(charge_rows):
        row_h = 66 if r_idx == len(charge_rows) - 1 else 56
        if r_idx == 0:
            fill, fg, f_l, f_r = (24, 34, 68), (255, 255, 255), f_head, f_head
        elif r_idx == len(charge_rows) - 1:
            fill, fg, f_l, f_r = (255, 244, 214), (24, 34, 68), f_head, f_total
        else:
            fill, fg, f_l, f_r = (255, 255, 255), (20, 20, 35), f_body, f_mono
        draw.rectangle([c_cols[0], y, c_cols[-1], y + row_h], fill=fill, outline=(24, 34, 68), width=2)
        draw.line([(c_cols[1], y), (c_cols[1], y + row_h)], fill=(24, 34, 68), width=2)
        draw.text((c_cols[0] + 18, y + (row_h - 28) // 2), label, fill=fg, font=f_l)
        bbox = draw.textbbox((0, 0), amt, font=f_r)
        aw = bbox[2] - bbox[0]
        draw.text((c_cols[2] - aw - 22, y + (row_h - (bbox[3] - bbox[1])) // 2 - 4), amt, fill=fg, font=f_r)
        y += row_h

    # Late fee notice box
    y += 46
    draw.rectangle([88, y, w - 88, y + 170], fill=(254, 242, 242), outline=(185, 28, 28), width=3)
    draw.text((116, y + 22), "Important Payment Notice:", fill=(185, 28, 28), font=f_head)
    draw.text(
        (116, y + 66),
        "• Late payment surcharge (late fee) of ₹50 applies if paid after 05 Jan 2027.",
        fill=(40, 20, 20),
        font=f_body,
    )
    draw.text(
        (116, y + 108),
        "• Amount payable after due date: ₹1,478.50. Verify ID DEMO-000-4821 before paying.",
        fill=(40, 20, 20),
        font=f_body,
    )

    # Footer
    draw.line([(88, h - 150), (w - 88, h - 150)], fill=(140, 145, 160), width=2)
    draw.text(
        (88, h - 126),
        "DEMO FOOTER: Fabricated sample electricity bill created purely for software testing.",
        fill=(95, 100, 115),
        font=_load_font("arial.ttf", 20),
    )
    draw.text(
        (88, h - 94),
        "No real utility, consumer number, or billing record is represented.",
        fill=(95, 100, 115),
        font=_load_font("arial.ttf", 20),
    )

    _draw_diagonal_stamp(img, "SAMPLE DATA")
    img.save(out_path, format="PNG")


def generate_clinic_prescription(out_path: Path) -> None:
    w, h = 1200, 1520
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    f_title = _load_font("arialbd.ttf", 40)
    f_sub = _load_font("arial.ttf", 23)
    f_head = _load_font("arialbd.ttf", 26)
    f_body = _load_font("arial.ttf", 24)
    f_rx = _load_font("arialbd.ttf", 54)
    f_med = _load_font("arialbd.ttf", 28)
    f_mono = _load_font("consolab.ttf", 25)

    _draw_watermark_ribbon(draw, w, "SAMPLE DATA — FABRICATED   |   NOT A REAL PRESCRIPTION")

    draw.rectangle([48, 96, w - 48, h - 56], outline=(11, 90, 68), width=4)
    draw.rectangle([48, 96, w - 48, 250], fill=(234, 248, 243), outline=(11, 90, 68), width=3)
    draw.text((88, 126), "Sample Community Clinic", fill=(11, 90, 68), font=f_title)
    draw.text((88, 180), "Dr. Demo Physician (MBBS — Synthetic Sample)   |   Reg. No: SAMPLE-0000", fill=(45, 75, 65), font=f_sub)
    draw.text((88, 212), "000 Example Street, Demo Town   |   Hours: 9:00 AM - 1:00 PM", fill=(65, 85, 78), font=f_sub)

    # Patient header
    y = 290
    draw.text((88, y), "Patient Name:", fill=(60, 75, 70), font=f_head)
    draw.text((310, y), "Sample Patient A", fill=(20, 20, 30), font=f_body)
    draw.text((740, y), "Visit Date:", fill=(60, 75, 70), font=f_head)
    draw.text((900, y), "28 Dec 2026", fill=(20, 20, 30), font=f_mono)

    y += 50
    draw.text((88, y), "Age / Sex:", fill=(60, 75, 70), font=f_head)
    draw.text((310, y), "62 / F (Sample)", fill=(20, 20, 30), font=f_body)
    draw.text((740, y), "Record ID:", fill=(60, 75, 70), font=f_head)
    draw.text((900, y), "RX-SAMPLE-104", fill=(20, 20, 30), font=f_mono)

    draw.line([(88, 412), (w - 88, 412)], fill=(11, 90, 68), width=2)

    # Rx section
    draw.text((88, 444), "Rx", fill=(11, 90, 68), font=f_rx)

    # Med 1
    y = 540
    draw.rectangle([88, y, w - 88, y + 150], fill=(248, 250, 249), outline=(11, 90, 68), width=2)
    draw.text((120, y + 26), "1. Tab. Metformin 500mg — 1-0-1 after food", fill=(20, 20, 30), font=f_med)
    draw.text((152, y + 76), "Schedule: 1 tablet after breakfast, 1 tablet after dinner  (Duration: 30 days)", fill=(55, 65, 65), font=f_body)
    draw.text((152, y + 110), "Qty: 60 tablets (synthetic demo dosage)", fill=(85, 95, 95), font=f_sub)

    # Med 2
    y = 724
    draw.rectangle([88, y, w - 88, y + 150], fill=(248, 250, 249), outline=(11, 90, 68), width=2)
    draw.text((120, y + 26), "2. Tab. Amlodipine 5mg — 1-0-0 morning", fill=(20, 20, 30), font=f_med)
    draw.text((152, y + 76), "Schedule: 1 tablet in the morning with water  (Duration: 30 days)", fill=(55, 65, 65), font=f_body)
    draw.text((152, y + 110), "Qty: 30 tablets (synthetic demo dosage)", fill=(85, 95, 95), font=f_sub)

    # Advice & follow-up
    y = 928
    draw.text((88, y), "Advice & Monitoring:", fill=(11, 90, 68), font=f_head)
    draw.text((112, y + 48), "• Check fasting blood sugar and blood pressure log before next visit.", fill=(30, 30, 40), font=f_body)
    draw.text((112, y + 90), "• Drink adequate water and do not stop tablets without asking the doctor.", fill=(30, 30, 40), font=f_body)

    y = 1094
    draw.rectangle([88, y, w - 88, y + 98], fill=(255, 244, 214), outline=(180, 120, 0), width=3)
    draw.text((116, y + 30), "Follow-up Date:  12 Jan 2027   (Bring BP & sugar logbook)", fill=(35, 25, 10), font=f_med)

    # Signature line
    draw.line([(w - 420, h - 220), (w - 88, h - 220)], fill=(40, 40, 50), width=2)
    draw.text((w - 410, h - 208), "Demo Physician (Sample Only)", fill=(60, 65, 70), font=f_sub)

    # Footer
    draw.line([(88, h - 150), (w - 88, h - 150)], fill=(140, 145, 160), width=2)
    draw.text(
        (88, h - 126),
        "DEMO FOOTER: Fabricated sample prescription for testing OCR reading aids only.",
        fill=(95, 100, 115),
        font=_load_font("arial.ttf", 20),
    )
    draw.text(
        (88, h - 94),
        "Not issued by a real doctor. Always verify dosages with a licensed doctor or pharmacist.",
        fill=(95, 100, 115),
        font=_load_font("arial.ttf", 20),
    )

    _draw_diagonal_stamp(img, "SAMPLE DATA")
    img.save(out_path, format="PNG")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    elec_path = OUT_DIR / "sample_electricity_bill.png"
    rx_path = OUT_DIR / "sample_clinic_prescription.png"
    generate_electricity_bill(elec_path)
    generate_clinic_prescription(rx_path)
    print(f"Generated {elec_path.name} ({elec_path.stat().st_size} bytes)")
    print(f"Generated {rx_path.name} ({rx_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
