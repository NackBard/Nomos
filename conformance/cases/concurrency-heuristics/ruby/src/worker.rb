module Worker
  $shared_counter = 0

  def self.fire_and_forget
    Thread.new { $shared_counter += 1 }
  end

  def self.coordinated
    t = Thread.new { 1 + 1 }
    t.join
  end
end
