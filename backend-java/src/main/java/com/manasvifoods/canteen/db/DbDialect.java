package com.manasvifoods.canteen.db;

public enum DbDialect {
  POSTGRES("postgres"),
  SQLITE("sqlite");

  private final String wireName;

  DbDialect(String wireName) {
    this.wireName = wireName;
  }

  public String wireName() {
    return wireName;
  }
}
