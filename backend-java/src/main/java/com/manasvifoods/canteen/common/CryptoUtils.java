package com.manasvifoods.canteen.common;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

public final class CryptoUtils {

  private static final SecureRandom RANDOM = new SecureRandom();
  private static final BCryptPasswordEncoder BCRYPT = new BCryptPasswordEncoder(10);

  private CryptoUtils() {}

  public static String hashPassword(String raw) {
    return BCRYPT.encode(raw);
  }

  public static boolean verifyPassword(String raw, String hashed) {
    if (hashed == null || hashed.isBlank()) {
      return false;
    }
    return BCRYPT.matches(raw, hashed);
  }

  public static String sha256Hex(String input) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(md.digest(input.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }

  public static String hmacSha256Hex(String secret, String payload) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return HexFormat.of().formatHex(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }

  public static boolean timingSafeEqual(String a, String b) {
    if (a == null || b == null || a.isEmpty() || b.isEmpty()) {
      return false;
    }
    return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
  }

  public static String generateOpaqueToken(int byteCount) {
    byte[] bytes = new byte[byteCount];
    RANDOM.nextBytes(bytes);
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }

  public static String generateQrCode(
      String orderId, String tokenDate, int tokenNo, String type, String qrHmacSecret) {
    String compactDate = tokenDate.replace("-", "");
    String prefix = "ORDER".equals(type) ? "O" : "C";
    String mac = hmacSha256Hex(qrHmacSecret, orderId + ":" + type + ":" + tokenDate + ":" + tokenNo)
        .substring(0, 12)
        .toUpperCase();
    return String.format("MF-%s-%03d-%s-%s", compactDate, tokenNo, prefix, mac);
  }

  private static byte[] deriveAesKey(String secret) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      return md.digest(secret.getBytes(StandardCharsets.UTF_8));
    } catch (Exception ex) {
      throw new IllegalStateException(ex);
    }
  }

  public static String encryptTenantSecret(String plaintext, String secret) {
    try {
      byte[] iv = new byte[12];
      RANDOM.nextBytes(iv);
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(deriveAesKey(secret), "AES"), new GCMParameterSpec(128, iv));
      byte[] cipherPlusTag = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
      int ctLen = cipherPlusTag.length - 16;
      byte[] ct = new byte[ctLen];
      byte[] tag = new byte[16];
      System.arraycopy(cipherPlusTag, 0, ct, 0, ctLen);
      System.arraycopy(cipherPlusTag, ctLen, tag, 0, 16);
      Base64.Encoder enc = Base64.getUrlEncoder().withoutPadding();
      return enc.encodeToString(iv) + "." + enc.encodeToString(tag) + "." + enc.encodeToString(ct);
    } catch (Exception ex) {
      throw new IllegalStateException("Encryption failed", ex);
    }
  }

  public static String decryptTenantSecret(String ciphertext, String secret) {
    try {
      String[] parts = ciphertext.split("\\.");
      if (parts.length != 3) {
        throw new IllegalArgumentException("Invalid encrypted secret format");
      }
      Base64.Decoder dec = Base64.getUrlDecoder();
      byte[] iv = dec.decode(parts[0]);
      byte[] tag = dec.decode(parts[1]);
      byte[] ct = dec.decode(parts[2]);
      byte[] combined = new byte[ct.length + tag.length];
      System.arraycopy(ct, 0, combined, 0, ct.length);
      System.arraycopy(tag, 0, combined, ct.length, tag.length);
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(deriveAesKey(secret), "AES"), new GCMParameterSpec(128, iv));
      return new String(cipher.doFinal(combined), StandardCharsets.UTF_8);
    } catch (Exception ex) {
      throw new IllegalStateException("Decryption failed", ex);
    }
  }
}
